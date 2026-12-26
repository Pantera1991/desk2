// A service worker, as in the extensions of today: answers the popup and fills the page in front.
chrome.runtime.onMessage.addListener((message, sender, answer) => {
  if (message.ask !== 'fill') return false;
  (async () => {
    const { opened = 0 } = await chrome.storage.local.get('opened');
    await chrome.storage.local.set({ opened: opened + 1 });
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const filled = await chrome.tabs.sendMessage(tab.id, { fill: ['test@example.com', 'not-a-real-password'] });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.title });
    answer({ url: tab.url, title: result, filled, opened: opened + 1 });
  })().catch((error) => answer({ error: String(error) }));
  return true;
});
