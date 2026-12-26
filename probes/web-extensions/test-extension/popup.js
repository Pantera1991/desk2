document.getElementById('fill').onclick = async () => {
  document.getElementById('result').textContent = JSON.stringify(await chrome.runtime.sendMessage({ ask: 'fill' }));
};
