document.documentElement.dataset.probe = 'content script is here';
chrome.runtime.onMessage.addListener((message, sender, answer) => {
  const fields = [document.querySelector('[type=email]'), document.querySelector('[type=password]')];
  fields.forEach((field, i) => {
    field.value = message.fill[i];
    for (const kind of ['input', 'change']) field.dispatchEvent(new Event(kind, { bubbles: true }));
  });
  answer(fields.length);
});
