// All WhatsApp Web DOM knowledge lives here. When WhatsApp changes its
// markup, this is (ideally) the only file to fix. Run scripts/diagnose.js in
// the WhatsApp console to see the current structure.
// Obfuscated class names change often, so we rely on ids, data-testid,
// data-icon and roles.
globalThis.WAT_SEL = {
  // Open conversation pane (replaced by WhatsApp on every chat switch).
  main: '#main',
  // Chat header inside #main.
  header: 'header',
  // Chat title inside the header (tried in order).
  title: [
    '[data-testid="conversation-info-header-chat-title"]',
    'span[dir="auto"][title]',
    'span[dir="auto"]',
    'h1, h2',
  ],
  // Clickable icons in the header (video call, search, menu).
  headerButtons: 'button, [role="button"]',
  // One message row (current WhatsApp). data-id may or may not embed the JID.
  row: '[data-testid^="conv-msg-"]',
  // Older WhatsApp: rows only had a data-id. Also used to find a chat JID.
  message: '[data-id]',
  // Bubble inside a row (used for position-based direction detection).
  bubble: '[data-testid="msg-container"]',
  // Direction markers. The tail only appears on the first message of a run.
  incomingMarker: '[data-icon="tail-in"], .message-in',
  outgoingMarker: '[data-icon="tail-out"], .message-out, [data-icon^="msg-check"], [data-icon^="msg-dblcheck"], [data-icon="msg-time"], [data-icon^="status-"]',
  // The body text of a message (also captions and quoted replies).
  text: 'span.selectable-text.copyable-text',
  // Inside a message: parts kept as-is in the translation (not translated).
  link: 'a[href]',
  // Mentions are recognised by their text ("@Name"), see dom.js isMention().
  // Message list container (its centre splits left/incoming from right/outgoing).
  panel: '[data-testid="conversation-panel-messages"]',
};
