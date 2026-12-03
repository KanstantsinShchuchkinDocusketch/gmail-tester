const gmail = require("./gmail");

(async () => {
  if (process.argv.length < 5) {
    console.error(`Usage: init.js <path-to-credentials.json> <path-to-token.json> <target-email> [port]`)
    console.error(`  port: Optional. Default is 32019. Set a custom port if needed.`)
    process.exit(1)
  }
  const port = process.argv[5] ? parseInt(process.argv[5], 10) : 32019;
  console.log(`[gmail] Sign in as ${process.argv[4]} when the browser opens...`);
  // Only authorize: authorize() runs the OAuth flow if needed and saves the token
  const client = await gmail.authorize(process.argv[2], process.argv[3], port);
  let data;
  try {
    ({ data } = await require("@googleapis/gmail").gmail({ version: "v1", auth: client }).users.getProfile({ userId: "me" }));
  } catch (err) {
    throw new Error(`Token check failed (${err.message || err}). If the token at ${process.argv[3]} is invalid or revoked, delete that file and re-run init.js.`);
  }
  if (String(data.emailAddress).toLowerCase() !== process.argv[4].toLowerCase()) {
    console.warn(`[gmail] Warning: token belongs to ${data.emailAddress}, not ${process.argv[4]}. Ignore if ${process.argv[4]} is an alias.`);
  }
  console.log(`[gmail] Token ready at ${process.argv[3]}. You're all set!`);
})().catch(err => {
  console.error("[gmail] Error:", err.message || err);
  process.exit(1);
});
