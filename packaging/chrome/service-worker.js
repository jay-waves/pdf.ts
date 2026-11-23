chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL('index.html') });
});

chrome.tabs.onUpdated.addListener((tabId, { url }) => {
  if (!url) return;
  const document = URL.parse(url);
  if (document?.protocol !== 'file:' || !document.pathname.toLowerCase().endsWith('.pdf')) return;
  chrome.tabs.update(tabId, {
    url: chrome.runtime.getURL(`index.html?file=${encodeURIComponent(url)}`),
  });
});
