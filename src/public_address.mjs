// Which addresses may be named to anyone but the site itself: a public archive, or a service that reads pages.
//
// An address can say something about the person who has it: a machine in their own network, an account, a key, a link
// shared with a few people. Those never leave the computer. When in doubt the answer is no: all that is lost is a
// second way to read one page.

import { lookup as systemLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const PRIVATE_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|private|test|example|invalid|onion|arpa)$/i;
// Services where an address names somebody's own files, mail or team.
const OWN_SPACE = /(^|\.)(sharepoint\.com|onedrive\.live\.com|1drv\.ms|office\.com|teams\.microsoft\.com|outlook\.(com|live\.com)|atlassian\.net|slack\.com|icloud\.com|dropbox\.com|box\.com|whatsapp\.com|(mail|drive|docs|calendar|meet|chat|keep|photos|accounts|admin)\.google\.com)$/i;
const SIGN_IN_HOST = /^(log-?in|sign-?in|accounts?|auth|sso|idp|mail|webmail|intranet|vpn|admin|app)\./i;
const SIGN_IN_PATH = /^(log-?in|sign-?in|sign-?on|sign-?out|log-?out|sso|saml2?|authorize|wp-login\.php|wp-admin|admin|(my-?)?account|check-?out|cart|basket|orders?|billing|invoices?|settings|dashboard|inbox|messages|(reset|forgot|change)-?password|password-?reset|password|unsubscribe)$/i;
const SECRET_NAME = /token|secret|passw|passphrase|session|signature|credential|api[-_]?key|access[-_]?key|(^|[-_])o?auth([-_]|$)|authori[sz]|jwt|otp|invit|reset|magic|unsubscribe|e-?mail|^(sig|sid|key|pwd|code)$/i;
// Marks that a click carries along. They name the visit and not the page, so they are taken off.
const TRACKING = /^(utm_\w+|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|ttclid|yclid|igshid|srsltid|mc_[ce]id|_hs(enc|mi)|hsCtaTracking|_g[al]|vero_id|oly_\w+_id|li_fat_id|dib(_tag)?|qid|crid|sprefix|p[df]_rd_\w+)$/i;
const EMAIL = /[^\s@/?&=]+@[^\s@/?&=]+\.[a-z]{2,}/i;

const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** True for a piece of an address that reads as a word, a number or words run together, and not as random signs. */
function wordy(piece) {
  if (/^(\d+|[A-Za-z]{1,3}\d{1,6}|\d{1,6}[A-Za-z]{1,4}|[A-Z]+\d{0,4}|[A-Z]?[a-z]+\d{0,4})$/.test(piece)) return true;
  const humps = /^([A-Z]?[a-z]+)+\d{0,4}$/.test(piece) ? piece.match(/[A-Z]?[a-z]+/g) : [];
  return humps.length > 0 && piece.length / humps.length >= 4; // LikeThisTitle, but not aBcDeFgH
}

/** A long random mix is an id nobody can guess, which is how a link shared with a few people is kept to them. */
function unguessable(value) {
  const s = decoded(value);
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(^|[^0-9a-z])[0-9a-f]{32,}([^0-9a-z]|$)/i.test(s)) return true;
  if (s.length < 20 || !/[a-z]/.test(s) || !/[A-Z]/.test(s) || !/\d/.test(s)) return false;
  return s.split(/[^A-Za-z0-9]+/).filter((piece) => piece && !wordy(piece)).join('').length >= 16;
}

/** The address without the part after # and without the marks of a click. */
export function tidyAddress(address) {
  const u = new URL(address);
  u.hash = '';
  for (const name of [...u.searchParams.keys()]) if (TRACKING.test(name)) u.searchParams.delete(name);
  return u.toString();
}

/** True when an address may be looked up in a public archive: a plain web address without a key in it. */
export function isPublicAddress(address) {
  let u;
  try { u = new URL(tidyAddress(address)); } catch { return false; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port) return false;
  const host = u.hostname;
  if (!host.includes('.') || isIP(host) || host.startsWith('[') || PRIVATE_NAME.test(host)) return false;
  if (EMAIL.test(decoded(u.pathname)) || EMAIL.test(decoded(u.search))) return false;
  for (const [name, value] of u.searchParams) if (SECRET_NAME.test(name) || unguessable(value)) return false;
  return !u.pathname.split('/').some(unguessable);
}

/** True for a sign-in, an account, a checkout or a place that holds somebody's own files. */
export function isPersonalAddress(address) {
  let u;
  try { u = new URL(address); } catch { return true; }
  return OWN_SPACE.test(u.hostname) || SIGN_IN_HOST.test(u.hostname) || u.pathname.split('/').some((part) => SIGN_IN_PATH.test(part));
}

const OWN_NETWORK = new BlockList();
for (const [from, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]]) OWN_NETWORK.addSubnet(from, bits, 'ipv4');
for (const [from, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) OWN_NETWORK.addSubnet(from, bits, 'ipv6');

/** True when a name leads only to the open internet. A company's own site often has a public name and a private place. */
export async function leadsOutside(hostname, lookup = systemLookup) {
  try {
    const found = await lookup(hostname, { all: true });
    return found.length > 0 && found.every(({ address }) => isIP(address) && !OWN_NETWORK.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4'));
  } catch {
    return false;
  }
}
