// Use a separate temporary staging project. Do not enter production settings.
// Do not add a secret, service-role key, Stripe key, or a real identity here.
export default Object.freeze({
  enabled: false,
  enableUsbcSignIn: false,
  enableBowlerSignup: false,
  enableEventBoards: false,
  supabaseUrl: "",
  supabasePublishableKey: "",
});
