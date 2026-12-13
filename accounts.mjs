import {config, stagingAccountsReady} from "./accounts-config.mjs";
import {formatPrize, prizeCents, resultCode, summarizeHistory} from "./bowler-history.mjs";

const byId = id => document.getElementById(id);
const status = message => { byId("alert").textContent = message; };
const panel = (id, visible) => { byId(id).hidden = !visible; };
const read = (form, key) => String(new FormData(form).get(key) || "").trim();
const memberKinds = {
  none: "No director membership",
  owner: "Owner",
  complimentary: "Complimentary lifetime director",
  trialing: "Director trial",
  active: "Paid director",
};

async function start() {
  if (!stagingAccountsReady()) return;
  let createClient;
  try {
    ({createClient} = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm"));
  } catch {
    status("Could not load the staging sign-in library.");
    return;
  }
  const client = createClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: { flowType:"pkce", storageKey:"sideaction-hq-staging-auth-v1" },
  });
  const callbackUrl = new URL("accounts.html", location.href).href;
  byId("environment").textContent = "Staging only. Use fictional bowler data and test accounts.";
  let account = null;
  let hasProfile = false;
  let bowlerReady = false;
  let recovery = false;
  let generation = 0;
  let authFormInFlight = false;
  const usbcSignInEnabled = config.enableUsbcSignIn === true;
  const bowlerSignupEnabled = config.enableBowlerSignup === true;
  panel("bowler-signup-control", bowlerSignupEnabled);
  panel("email-only-signup", !bowlerSignupEnabled);
  function toggleSignup(open) {
    panel("bowler-signup-form", open);
    byId("open-bowler-signup").setAttribute("aria-expanded", String(open));
    if (open) byId("bowler-signup-form").elements.fullName.focus();
  }
  byId("open-bowler-signup").addEventListener("click", () => {
    toggleSignup(byId("bowler-signup-form").hidden);
  });
  panel("usbc-login-panel", usbcSignInEnabled);

  function clearReceipt() {
    byId("issued-code").textContent = "";
    panel("claim-receipt", false);
  }
  function clearPrivatePage() {
    hasProfile = false;
    bowlerReady = false;
    byId("account-id").textContent = "";
    byId("membership").textContent = "";
    byId("verification").textContent = "";
    for (const id of ["profile-form","result-form","claim-form","complimentary-form","verification-form"]) byId(id).reset();
    for (const id of ["history","history-summary"]) byId(id).replaceChildren();
    clearReceipt();
  }
  function renderHistory(history) {
    const {results,games,average,high,recordedPrizes} = summarizeHistory(history);
    const entries = Object.entries({
      "Linked results":results, "Games":games, "Average":average === null ? "—" : average.toFixed(1),
      "High game":high ?? "—", "Recorded prizes":recordedPrizes === null ? "—" : formatPrize(recordedPrizes)
    });
    byId("history-summary").replaceChildren(...entries.map(([label,value]) => {
      const group = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = label; dd.textContent = value; group.append(dt,dd); return group;
    }));
    const items = history.map(row => {
      const li = document.createElement("li");
      const prize = row.prize_cents == null ? "" : " · Prize " + formatPrize(row.prize_cents);
      li.textContent = row.event_date + " · " + row.event_name + ": " + row.scratch_scores.join(" / ") + prize;
      return li;
    });
    if (!items.length) items.push(Object.assign(document.createElement("li"), {textContent:"No linked results yet."}));
    byId("history").replaceChildren(...items);
  }
  function updatePanels() {
    panel("auth-panel", !account && !recovery);
    panel("recovery-panel", recovery);
    panel("account-panel", Boolean(account) && !recovery);
    panel("profile-setup-note", Boolean(account) && !bowlerReady && !recovery);
    panel("bowler-tools", Boolean(account) && bowlerReady && !recovery);
    panel("director-panel", Boolean(account && Object.hasOwn(memberKinds, account.membership_kind) && account.membership_kind !== "none") && !recovery);
    panel("owner-panel", account?.membership_kind === "owner" && !recovery);
  }
  async function check(operation) {
    const {data,error} = await operation;
    if (error) throw Error(error.message);
    return data;
  }
  async function refresh() {
    const version = ++generation;
    const {data} = await client.auth.getUser().catch(() => ({data:null}));
    if (version !== generation || recovery) return;
    if (!data?.user) {
      account = null;
      clearPrivatePage();
      updatePanels();
      return;
    }
    if (account && account.user_id !== data.user.id) {
      account = null;
      clearPrivatePage();
      updatePanels();
    }
    try {
      const [info, profile] = await Promise.all([
        check(client.rpc("sa_account_info")),
        check(client.from("sa_bowler_profile").select("display_name,usbc_claim").eq("user_id",data.user.id).maybeSingle()),
      ]);
      if (version !== generation || recovery) return;
      const ready = Boolean(profile?.usbc_claim);
      const history = ready ? await check(client.rpc("sa_my_bowler_history")) : [];
      if (version !== generation || recovery) return;
      account = info;
      hasProfile = Boolean(profile);
      bowlerReady = ready;
      byId("account-id").textContent = info.user_id;
      byId("membership").textContent = memberKinds[info.membership_kind] || "No director membership";
      const verified = Boolean(info.verified_usbc && info.verified_usbc === profile?.usbc_claim);
      byId("verification").textContent = verified
        ? (usbcSignInEnabled ? "Your verified USBC number can sign in to SideAction HQ." : "USBC number reviewed by the site owner.")
        : "USBC number not verified. A self-reported number cannot be used to sign in.";
      byId("profile-setup-note").textContent = info.membership_kind === "none"
        ? "Add your USBC number to finish setup and unlock your private results."
        : "Director access is ready. If you also bowl, add a USBC number to this same account.";

      const form = byId("profile-form");
      form.elements.displayName.value = profile?.display_name || "";
      form.elements.usbc.value = profile?.usbc_claim || "";
      form.elements.usbc.readOnly = verified;
      renderHistory(history);
      updatePanels();
    } catch {
      if (version !== generation || recovery) return;
      account = null;
      clearPrivatePage();
      updatePanels();
      status("Could not load the staging account. Confirm your email and staging setup.");
    }
  }
  function submit(id, handler) {
    byId(id).addEventListener("submit", async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const buttons = Array.from(form.querySelectorAll("button"));
      if (buttons.some(button => button.disabled)) return;
      buttons.forEach(button => { button.disabled = true; });
      status("");
      try { await handler(form, event.submitter?.value); }
      catch (err) { status(err.message || "The staging request did not complete."); }
      finally { buttons.forEach(button => { button.disabled = false; }); }
    });
  }
  submit("bowler-signup-form", async form => {
    if (!bowlerSignupEnabled || authFormInFlight) return;
    authFormInFlight = true;
    try {
      const email = read(form,"email").toLowerCase();
      const fullName = read(form,"fullName");
      const usbc = normalizeNumber(read(form,"usbc"));
      const password = form.elements.password.value;
      if (!fullName || !usbc || password.length < 12) throw Error("Complete all four fields to sign up.");
      const response = await fetch("/api/sideaction/bowler-signup", {
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({email,fullName,usbc}),
        credentials:"omit", mode:"same-origin", cache:"no-store", redirect:"error"
      });
      if (!response.ok) throw Error("Could not start signup. Check the fields and try again.");
      const {draft} = await response.json();
      if (typeof draft !== "string" || !/^[0-9a-f]{64}$/.test(draft)) throw Error("Could not start signup. Try again.");
      try { await check(client.auth.signUp({email, password, options:{
        emailRedirectTo:callbackUrl,data:{sa_bowler_signup_draft:draft},
      }})); }
      catch { throw Error("Could not start signup. Check the address and try again later."); }
      form.reset();
      toggleSignup(false);
      status("If registration is available for this address, check your email to finish signup.");
      await refresh();
    } finally {
      form.elements.password.value = "";
      authFormInFlight = false;
    }
  });
  submit("auth-form", async (form, action) => {
    if (authFormInFlight) return;
    const email = read(form, "email");
    if (!form.elements.email.checkValidity()) { form.elements.email.reportValidity(); return; }
    const password = form.elements.password.value;
    form.elements.password.value = "";
    if (action === "recover") {
      try { await client.auth.resetPasswordForEmail(email, {redirectTo:callbackUrl}); } catch {}
      status("If the address has an account, a reset email will arrive.");
      return;
    }
    authFormInFlight = true;
    try {
      if (action === "sign-up") {
        if (bowlerSignupEnabled) return;
        if (password.length < 12) throw Error("Use a password with at least 12 characters.");
        try { await check(client.auth.signUp({email,password,options:{emailRedirectTo:callbackUrl}})); }
        catch { throw Error("Could not start signup. Check the address and try again later."); }
        status("If registration is available for this address, check your email before signing in.");
      } else {
        try { await check(client.auth.signInWithPassword({email,password})); }
        catch { throw Error("Could not sign in. Check the email, password, and confirmation message."); }
        status("Signed in.");
      }
      await refresh();
    } finally {
      authFormInFlight = false;
    }
  });
  submit("usbc-login-form", async form => {
    if (!usbcSignInEnabled || authFormInFlight) return;
    const password = form.elements.password.value;
    form.elements.password.value = "";
    const number = normalizeNumber(read(form, "number"));
    const denied = "Could not sign in with that number and password. Use email to finish setup or recover your account.";
    authFormInFlight = true;
    try {
      const response = await fetch("/api/sideaction/usbc-sign-in", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({number, password}),
        cache: "no-store", credentials: "omit", mode: "same-origin", redirect: "error",
      });
      if (!response.ok) throw Error(denied);
      const session = await response.json();
      if (session.ok !== true || typeof session.access_token !== "string" || typeof session.refresh_token !== "string") throw Error(denied);
      await check(client.auth.setSession({access_token: session.access_token, refresh_token: session.refresh_token}));
    } catch {
      throw Error(denied);
    } finally {
      authFormInFlight = false;
    }
    form.reset();
    status("Signed in.");
    await refresh();
  });
  submit("recovery-form", async form => {
    const password = form.elements.password.value;
    form.elements.password.value = "";
    await check(client.auth.updateUser({password}));
    recovery = false;
    status("Password updated.");
    await refresh();
  });
  byId("sign-out").addEventListener("click", async () => {
    try { await check(client.auth.signOut()); await refresh(); status("Signed out."); }
    catch { status("Could not sign out of the staging account."); }
  });
  const normalizeNumber = value => {
    if (!value) return null;
    const normalized = value.toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9-]{2,31}$/.test(normalized)) throw Error("Enter a membership number using letters, digits or dashes.");
    return normalized;
  };
  const validId = value => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw Error("Enter a valid account reference.");
    return value;
  };
  submit("profile-form", async form => {
    if (!account) return;
    const details = {
      display_name: read(form,"displayName"), usbc_claim: normalizeNumber(read(form,"usbc")),
    };
    if (!details.display_name) throw Error("Enter a display name.");
    if (!details.usbc_claim) throw Error("A USBC number is required for a bowler account.");
    const table = client.from("sa_bowler_profile");
    await check(hasProfile ? table.update(details).eq("user_id",account.user_id) : table.insert(details));
    await refresh();
    status("Profile saved.");
  });
  submit("complimentary-form", async (form, action) => {
    if (!["grant","revoke"].includes(action)) return;
    const grant = action === "grant";
    if (!confirm(`${grant ? "Grant" : "Revoke"} complimentary access for this staging account?`)) return;
    const changed = await check(client.rpc("sa_set_complimentary",{p_user_id:validId(read(form,"id")),p_grant:grant}));
    status(changed ? (grant ? "Complimentary access granted." : "Complimentary access revoked.") : "No change needed.");
  });
  submit("verification-form", async (form, action) => {
    if (!["verify","clear"].includes(action)) return;
    const usbc = action === "clear" ? null : normalizeNumber(read(form,"usbc"));
    if (!usbc && action === "verify") throw Error("Enter the independently checked number.");
    if (usbc && !confirm("Mark this number externally reviewed for the matching staging account?")) return;
    await check(client.rpc("sa_set_verified_usbc",{p_user_id:validId(read(form,"id")),p_usbc_number:usbc}));
    status(usbc ? "Review recorded." : "Verification cleared.");
  });
  submit("claim-form", async form => {
    if (!bowlerReady) throw Error("Enter your USBC number to finish account setup first.");
    const code = resultCode(read(form,"code"));
    if (!code) throw Error("Enter the full result code from your director.");
    const actor = account?.user_id;
    if (!actor) return;
    const linked = await check(client.rpc("sa_claim_bowler_result", {p_code:code}));
    if (account?.user_id !== actor) return;
    form.reset();
    if (!linked) throw Error("This code could not be linked. Ask your director for a current code.");
    await refresh();
    if (account?.user_id === actor) status("Result linked to your private history.");
  });
  byId("copy-code").addEventListener("click", async () => {
    const code = byId("issued-code").textContent;
    if (!code) return;
    try { await navigator.clipboard.writeText(code); status("Result code copied."); }
    catch { status("Select the code to copy it manually."); }
  });
  submit("result-form", async form => {
    const actor = account?.user_id;
    if (!actor) return;
    clearReceipt();
    const scores = read(form,"scores").split(",").map(value => value.trim());
    if (scores.length < 1 || scores.length > 30 || scores.some(value => !/^\d{1,3}$/.test(value) || Number(value) > 300)) {
      throw Error("Enter 1–30 whole-number scores from 0 to 300.");
    }
    const receipt = await check(client.rpc("sa_prepare_bowler_result", {
      p_event_ref:read(form,"eventRef"), p_registration_ref:read(form,"regRef"), p_event_name:read(form,"eventName"),
      p_event_date:read(form,"eventDate"), p_scratch_scores:scores.map(Number), p_prize_cents:prizeCents(read(form,"prize")),
    }));
    if (account?.user_id !== actor) return;
    if (receipt?.code) {
      byId("issued-code").textContent = receipt.code;
      panel("claim-receipt", true);
      status("Result saved. Give the code only to this bowler.");
    } else {
      status("The linked result was updated. No new code is needed.");
    }
    form.reset();
  });
  client.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") {
      recovery = true;
      ++generation;
      account = null;
      clearPrivatePage();
      updatePanels();
    } else if (event === "SIGNED_OUT") {
      ++generation;
      account = null;
      recovery = false;
      clearPrivatePage();
      updatePanels();
    } else if (event === "SIGNED_IN" || event === "INITIAL_SESSION") {
      if (authFormInFlight || (session?.user?.id && session.user.id === account?.user_id)) return;
      if (session?.user?.id && account && account.user_id !== session.user.id) {
        ++generation;
        account = null;
        clearPrivatePage();
        updatePanels();
      }
      setTimeout(refresh,0);
    }
  });
}
start().catch(() => status("The staging account preview could not start."));
