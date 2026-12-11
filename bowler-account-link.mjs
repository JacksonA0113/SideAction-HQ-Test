import { stagingAccountsReady } from "./accounts-config.mjs";
if (stagingAccountsReady()) document.getElementById("bowler-account-link").hidden = false;
