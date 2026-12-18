// The tracking parameters «clean the link» (feature 17) offers to drop — a
// list kept on its own so it can be reviewed. Only names that carry no
// function are here: `ref`, `source`, `si` and the like stay, since a page may
// need them. Compared lower-cased.

export const TRACKING_PREFIXES = Object.freeze(['utm_']);

export const TRACKING_PARAMS = Object.freeze([
  // Ad-click ids
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid', 'ttclid', 'li_fat_id',
  // Mail and marketing
  'mc_cid', 'mc_eid', 'mkt_tok', '_hsenc', '_hsmi', 'vero_id', 'oly_anon_id', 'oly_enc_id',
  // Share and analytics ids
  'igshid', 'igsh', 'srsltid', '_ga', '_gl',
]);

// Any of these marks a signed or temporary link, whose original is kept.
export const SIGNED_PARAMS = Object.freeze([
  'signature', 'sig', 'token', 'access_token', 'auth', 'expires', 'expiry', 'exp', 'hmac', 'policy',
  'key-pair-id', 'x-amz-signature', 'x-amz-expires', 'x-amz-security-token', 'x-goog-signature', 'x-goog-expires',
]);
