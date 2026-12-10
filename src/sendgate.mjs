// THE SEND DECISION, and nothing else. Pure: it reads the values it is handed and returns an answer. It imports nothing, so it cannot send, reach the
// network, ask for a token or touch Gmail. src/gmailsend.mjs (the module that can send) uses these two functions for its own gate, and the web app reads the same
// decision from here, so a page can load the decision without loading the sender (web/test/send.test.mjs and test/gmailsend.test.mjs check both).

// THE SWITCH, read in one place. Anything but the boolean true is off.
export const sendingEnabled = (config) => config?.sending?.enabled === true;

// Whether sending is allowed, and why not, by the rules the send gate applies: the sending switch (config.json sending.enabled, true only when it is the boolean
// true), then the kill switch (config.json killSwitch, any truthy value; a KILL file or document; or OUTBOUND_KILL=1, exactly that value). The pages that say whether
// sending is allowed (the status line, the approve message, the Send button) read THIS function, so they cannot say "allowed" when the engine would refuse. `killFile`:
// a KILL file in the data folder, or the KILL document on the platform. When sending is off the code is SENDING_OFF even if the kill switch is also on.
export function sendDecision({ config, killFile = false, env = process.env } = {}) {
  const kill = { config: !!config?.killSwitch, file: !!killFile, env: env?.OUTBOUND_KILL === '1' };
  const on = sendingEnabled(config);
  const killed = kill.config || kill.file || kill.env;
  return { on, killed, kill, allowed: on && !killed, code: !on ? 'SENDING_OFF' : killed ? 'KILL_SWITCH' : null };
}
