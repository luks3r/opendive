# Experimental visible Phi control

For Apple silicon macOS, Phi Browser 2.9+ and @phibrowser/cli 0.5.0.
Quit other OpenDive instances. In the source checkout run

```sh
npm install -g @phibrowser/cli@0.5.0
npm ci
npm run driver
phi space-list
OPENDIVE_PHI_CLI="$(command -v phi)" npm start
```

Use a trusted absolute CLI path. In Phi allow agent access to your Spaces and review the CLI permission prompt yourself. Keep just one ordinary Phi window open with a public HTTPS page selected. In OpenDive enable Settings → Workspace → Connect my browser automatically. Use Drive with a native tool-calling model. Leave OPENDIVE_PHI_CLI unset to disable this experiment.

Try saying “Read the links in my visible Phi tab, scroll the page down 550 pixels and tell me what changed.” Check the tool history for get_browser_state, browser_pointer and a fresh read. A simple direct scroll command may use the built-in desktop shortcut instead. Inspect the screen to verify movement. A dispatched wheel event does not guarantee content moved.

Only the current tab map and vertical page scroll use Phi. Other gestures use normal desktop controls. The map can include offscreen items and is sent to your selected model. Use a test page without sensitive data. Window and tab checks are separate CLI calls. Avoid switching tabs during a gesture because there is a race between inspection and input. Rebind after navigation. A refusal stops the browser path for that request.

Run `node --test scripts/check-phi.js` for simulated checks. Live macOS and voice verification is pending.
