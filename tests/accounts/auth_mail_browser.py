"""Real Auth browser acceptance test for a loopback-only instance and test mailbox."""
import os
import secrets
import time
from html.parser import HTMLParser
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, build_opener
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

SDK_URL = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm"


def local_origin(url):
    p = urlsplit(url)
    if p.scheme != "http" or p.hostname not in {"127.0.0.1", "localhost"} or not p.port or p.username or p.password:
        raise ValueError("The account, API, and mailbox URLs must all point to explicit loopback ports.")
    return f"http://{p.netloc}"


class MailLinks(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.links = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.links.append(dict(attrs).get("href", ""))


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def mailpit_link(mail_origin, api_origin, app_origin, address, kind):
    """Read only the unique test recipient and return a link for the expected action."""
    endpoint = mail_origin + "/view/latest.html?" + urlencode({"query": "to:" + address})
    opener = build_opener(NoRedirects())
    deadline = time.monotonic() + 14
    while time.monotonic() < deadline:
        try:
            with opener.open(endpoint, timeout=3) as response:
                html = response.read().decode("utf-8")
            for link in MailLinks(html).links:
                parsed = urlsplit(link)
                if parsed.path != "/auth/v1/verify" or local_origin(link) != api_origin:
                    continue
                params = parse_qs(parsed.query)
                if params.get("type") != [kind]:
                    continue
                if any(local_origin(next_url) != app_origin for next_url in params.get("redirect_to", [])):
                    raise AssertionError("Confirmation link redirects outside the test site")
                return link
        except HTTPError as error:
            if error.code != 404:
                raise
        time.sleep(0.15)
    raise AssertionError(f"No {kind} email with a valid link appeared in the local test mailbox")


def run(base, api, mail, browser_path, offline_sdk=False, extra_check=None, use_signup_button=False):
    app_origin, api_origin, mail_origin = map(local_origin, (base, api, mail))
    with sync_playwright() as playwright, playwright.chromium.launch(
        headless=True, executable_path=browser_path, args=["--no-sandbox"]
    ) as browser:
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)

        def route(request):
            url = request.request.url
            if offline_sdk and url == SDK_URL:
                request.fulfill(content_type="text/javascript", headers={"Access-Control-Allow-Origin": "*"},
                                body=f'export {{createClient}} from "{app_origin}/sdk.js";')
            elif url.startswith((app_origin + "/", api_origin + "/", "https://cdn.jsdelivr.net/npm/")):
                request.continue_()
            else:
                request.abort()

        ctx.route("**/*", route)
        page = ctx.new_page()
        page.set_default_timeout(11000)
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(base)
        address = "bowler-" + uuid4().hex[:12] + "@sideaction.example"
        original = "Test!1-" + secrets.token_urlsafe(20)
        updated = "Test!2-" + secrets.token_urlsafe(20)
        email_field, password = (page.locator("#auth-form").get_by_label(name, exact=True) for name in ("Email", "Password"))
        sign_in = page.get_by_role("button", name="Sign in", exact=True)
        alert = page.locator("#alert")
        profile = page.get_by_role("heading", name="Your profile")

        def fill_credentials(passphrase):
            email_field.fill(address)
            password.fill(passphrase)

        full_name = "Fictional Mobile Bowler"
        if use_signup_button:
            page.get_by_role("button", name="Sign Up", exact=True).click()
            form = page.locator("#bowler-signup-form")
            assert form.locator("input:required").count() == 4
            form.get_by_label("Full name", exact=True).fill(full_name)
            form.get_by_label("Email", exact=True).fill(address)
            form.get_by_label("Password", exact=True).fill(original)
            form.get_by_label("USBC number", exact=True).fill("SANDBOX-123")
            with page.expect_response(lambda r: "/auth/v1/signup" in r.url) as signup:
                form.get_by_role("button", name="Create bowler account", exact=True).click()
            marker = signup.value.request.post_data_json.get("data")
            assert list(marker) == ["sa_bowler_signup_draft"] and len(marker["sa_bowler_signup_draft"]) == 64
        else:
            fill_credentials(original)
            with page.expect_response(lambda r: "/auth/v1/signup" in r.url) as signup:
                page.get_by_role("button", name="Create an account", exact=True).click()
        assert signup.value.ok, f"Signup returned {signup.value.status}"
        expect(alert).to_contain_text("check your email")
        link = mailpit_link(mail_origin, api_origin, app_origin, address, "signup")
        print("PASS: Supabase created a real test signup and sent an email to the local mailbox.", flush=True)

        fill_credentials(original)
        with page.expect_response(lambda r: "/token?grant_type=password" in r.url) as attempt:
            sign_in.click()
        failure = attempt.value.json()
        assert attempt.value.status == 400 and (
            "email_not_confirmed" in (failure.get("error_code"), failure.get("code"),
                                      attempt.value.headers.get("x-sb-error-code"))
            or failure.get("error_description") == "Email not confirmed"
        ), "Sign-in did not fail for an unconfirmed email"
        print("PASS: The password does not sign in before email confirmation.", flush=True)

        if use_signup_button:
            # Confirm in a fresh browser context with no local draft, then sign in
            # on the original device. The verified profile needs no second form.
            other = browser.new_context()
            other.route("**/*",route)
            other.new_page().goto(link,wait_until="domcontentloaded")
            other.close()
            fill_credentials(original)
            sign_in.click()
            expect(profile).to_be_visible(timeout=10000)
            expect(page.get_by_label("Display name",exact=True)).to_have_value(full_name)
            expect(page.get_by_label("USBC number (required)")).to_have_value("SANDBOX-123")
            expect(page.locator("#profile-setup-note")).to_be_hidden()
            print("PASS: a fresh browser confirmed the email and all signup details linked automatically.", flush=True)
        else:
            page.goto(link, wait_until="domcontentloaded")
            expect(profile).to_be_visible(timeout=10000)
            name = page.get_by_label("Display name")
            usbc = page.get_by_label("USBC number (required)")
            name.fill(full_name)
            page.get_by_role("button", name="Save profile").click()
            assert usbc.evaluate("(field) => field.validity.valueMissing")
            usbc.fill("SANDBOX-123")
            page.get_by_role("button", name="Save profile").click()
            expect(alert).to_contain_text("Profile saved.")
            print("PASS: The actual link confirms the account; the test profile saves with a required USBC number.", flush=True)
        usbc = page.get_by_label("USBC number (required)")

        sign_out = page.get_by_role("button", name="Sign out", exact=True)
        sign_out.click()
        expect(email_field).to_be_visible()
        email_field.fill(address)
        with page.expect_response(lambda r: "/auth/v1/recover" in r.url) as recover:
            page.get_by_role("button", name="Reset password", exact=True).click()
        assert recover.value.ok, f"Recovery returned {recover.value.status}"
        page.goto(mailpit_link(mail_origin, api_origin, app_origin, address, "recovery"), wait_until="domcontentloaded")
        page.get_by_label("New password", exact=True).fill(updated)
        page.get_by_role("button", name="Save new password", exact=True).click()
        expect(alert).to_have_text("Password updated.")
        sign_out.click()
        fill_credentials(original)
        with page.expect_response(lambda r: "/token?grant_type=password" in r.url) as stale:
            sign_in.click()
        assert stale.value.status == 400, "Old password was not denied"
        fill_credentials(updated)
        sign_in.click()
        expect(profile).to_be_visible()
        expect(usbc).to_have_value("SANDBOX-123")
        assert not errors, errors
        print("PASS: Recovery email opened; old password was denied, and new password preserved the profile.", flush=True)
        if extra_check:
            extra_check(page, address, updated, app_origin)


if __name__ == "__main__":
    run(os.environ["SIDEACTION_AUTH_TEST_PAGE"], os.environ["SIDEACTION_AUTH_TEST_API"],
        os.environ["SIDEACTION_AUTH_TEST_MAILBOX"], os.environ.get("CHROMIUM_PATH"),
        offline_sdk=os.environ.get("SIDEACTION_AUTH_TEST_OFFLINE_SDK") == "1",
        use_signup_button=os.environ.get("SIDEACTION_AUTH_TEST_SIGNUP_BUTTON") == "1")
