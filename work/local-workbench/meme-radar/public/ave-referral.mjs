export const AVE_REFERRAL_CODE = '0001';
export const AVE_BUBBLE_ORIGIN = 'https://avebubble.github.io/';

export function withAveReferral(value) {
  if (typeof value !== 'string') return value;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const isAveHost = host === 'ave.ai' || host.endsWith('.ave.ai') || host === 'bubble.aveai.trade' || host === 'avebubble.github.io';
    if (!['http:', 'https:'].includes(url.protocol) || !isAveHost) return value;
    if (host === 'share.ave.ai') {
      url.searchParams.set('code', AVE_REFERRAL_CODE);
      url.searchParams.delete('ref');
    } else {
      url.searchParams.set('ref', AVE_REFERRAL_CODE);
    }
    return url.toString();
  } catch { return value; }
}

export function aveBubbleUrl(chain, address, lang = 'zh-cn') {
  const slug = ({ sol: 'solana' })[String(chain || '').toLowerCase()] || String(chain || '').toLowerCase();
  const url = new URL(AVE_BUBBLE_ORIGIN);
  url.searchParams.set('token_id', `${String(address || '').trim()}-${slug}`);
  url.searchParams.set('lang', lang === 'en' ? 'en' : 'zh-cn');
  return withAveReferral(url.toString());
}

function rewrite(anchor) {
  const raw = anchor?.getAttribute?.('href');
  if (!raw) return;
  const next = withAveReferral(raw);
  if (next !== raw) anchor.setAttribute('href', next);
}

function rewriteTree(root) {
  if (root?.matches?.('a[href]')) rewrite(root);
  for (const anchor of root?.querySelectorAll?.('a[href]') || []) rewrite(anchor);
}

if (typeof document !== 'undefined') {
  const start = () => {
    rewriteTree(document);
    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes') rewrite(record.target);
        for (const node of record.addedNodes || []) rewriteTree(node);
      }
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['href'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
  document.addEventListener('click', event => rewrite(event.target?.closest?.('a[href]')), true);
}
