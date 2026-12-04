# Browser operation coverage

Run `npm run test:browser` with `CHROMIUM_PATH` set. Tests start a loopback
app with synthetic data and intercept API or wallet responses where a
scenario needs a specific state. The default startup smoke checks forum
feed, post detail, Disputes, wiki and proposal detail at desktop and phone
widths. It checks the offline write refusal and records browser requests.

Other suites cover proposal and Decision display, support, challenge and
case panels, Keeper journeys, wallet discovery and restore, session,
identity, and community content. Wallet submission and receipt cases use
simulated wallet responses.

See the [contributor guide](../.honey) for commands and screenshot output.
