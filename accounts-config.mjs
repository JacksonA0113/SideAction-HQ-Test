import config from "./accounts-staging-config.mjs";

// The known live project is deliberately excluded in this review branch.
const productionHost = "aupgeqambqpxmuhdmadb.supabase.co";
export function stagingAccountsReady(settings = config) {
  if (!settings.enabled || !/^sb_publishable_[a-z0-9_-]+$/i.test(settings.supabasePublishableKey)) return false;
  try {
    const url = new URL(settings.supabaseUrl);
    const cloud = url.protocol === "https:" && /^[a-z0-9]+\.supabase\.co$/.test(url.hostname) && url.hostname !== productionHost;
    const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    return (cloud || local) && url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}
export {config};
