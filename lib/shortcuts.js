/* Shows the shortcuts this browser actually has. People change them, and
   Chrome leaves one empty if another extension already uses the keys. */
async function shortcutFor(name) {
  const commands = await chrome.commands.getAll();
  return commands.find((c) => c.name === name)?.shortcut || "";
}
async function fillShortcuts() {
  for (const el of document.querySelectorAll("kbd[data-command]")) {
    el.textContent = (await shortcutFor(el.dataset.command)) || "not set";
  }
}
