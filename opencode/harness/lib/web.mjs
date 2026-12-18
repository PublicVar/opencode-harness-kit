// harness-kit — lecture web pour l'agent harness-research, partagée par oc-fetch, la gate « sources » et le pilote.
//
// Principes :
//   - lecture libre de tout site public, mais jamais d'adresse locale ou privée (contrôle à la résolution DNS
//     de chaque connexion, redirections comprises) : une page piégée ne peut pas faire lire tes services locaux ;
//   - la page est découpée selon SA structure (titres, tableaux, listes), jamais par une fenêtre de taille fixe :
//     le modèle lit d'abord le plan, puis des sections entières ; un tableau n'est jamais coupé ;
//   - le texte extrait est gardé en cache avec sa date et son empreinte : la gate « sources » y retrouve
//     mot pour mot chaque citation, sans réseau ;
//   - la confiance se décide par familles de domaines (suffixes), pas par une liste exhaustive d'hôtes.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lookup as dnsLookup } from "node:dns";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { join } from "node:path";
import zlib from "node:zlib";

export const CHARS_PER_TOKEN = 3.3;
export const tokens = (s) => Math.ceil(String(s).length / CHARS_PER_TOKEN);
export const sha = (s, algo = "sha256") => createHash(algo).update(s).digest("hex");

// ------------------------------------------------------------------ confiance et réseau
export function hostOf(url) { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; } }
export function trustOf(cfg, url) {
  const h = hostOf(url);
  if (!h) return "invalide";
  return (cfg.research?.trusted ?? []).some((s) => { const t = String(s).toLowerCase().replace(/^\*?\.?/, ""); return h === t || h.endsWith(`.${t}`); })
    ? "officielle" : "secondaire";
}
/** Adresse locale, privée, réservée : jamais lue (sauf research.allowPrivate, pour les tests du kit). */
export function isPrivateAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const x = ip.toLowerCase();
  if (x.startsWith("::ffff:")) return isPrivateAddress(x.slice(7));
  return x === "::" || x === "::1" || /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x);
}

function getOnce(url, { allowPrivate, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return reject(new Error(`protocole refusé : ${u.protocol}`));
    const safeLookup = (host, opts, cb) => dnsLookup(host, { ...opts, all: true }, (err, addrs) => {
      if (err) return cb(err);
      const bad = addrs.find((a) => isPrivateAddress(a.address));
      if (bad && !allowPrivate) return cb(new Error(`adresse locale ou privée refusée (${host} -> ${bad.address})`));
      return opts.all ? cb(null, addrs) : cb(null, addrs[0].address, addrs[0].family);
    });
    if (isIP(u.hostname.replace(/^\[|\]$/g, "")) && isPrivateAddress(u.hostname.replace(/^\[|\]$/g, "")) && !allowPrivate)
      return reject(new Error(`adresse locale ou privée refusée (${u.hostname})`));
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.get(u, { lookup: safeLookup, timeout: timeoutMs, headers: {
      "user-agent": "Mozilla/5.0 (X11; Linux x86_64) harness-kit-research", "accept": "text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,*/*;q=0.5",
      "accept-language": "fr,en;q=0.8", "accept-encoding": "gzip, deflate, br" } }, (res) => {
      const chunks = []; let n = 0;
      res.on("data", (c) => { n += c.length; if (n > maxBytes) { req.destroy(new Error(`page trop grosse (> ${maxBytes} octets)`)); } else chunks.push(c); });
      res.on("end", () => {
        let body = Buffer.concat(chunks);
        const enc = String(res.headers["content-encoding"] ?? "");
        try {
          if (enc.includes("gzip")) body = zlib.gunzipSync(body);
          else if (enc.includes("br")) body = zlib.brotliDecompressSync(body);
          else if (enc.includes("deflate")) body = zlib.inflateSync(body);
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });
    req.on("timeout", () => req.destroy(new Error(`aucune réponse en ${timeoutMs / 1000} s`)));
    req.on("error", reject);
  });
}
/** GET avec redirections suivies une à une (chaque étape repasse le contrôle d'adresse). */
export async function safeGet(url, cfg) {
  const R = cfg.research ?? {};
  const o = { allowPrivate: !!R.allowPrivate, timeoutMs: (R.timeoutSec ?? 20) * 1000, maxBytes: R.maxBytes ?? 8 << 20 };
  let cur = url;
  for (let hop = 0; hop <= 5; hop++) {
    const r = await getOnce(cur, o);
    if (r.status >= 300 && r.status < 400 && r.headers.location) { cur = new URL(r.headers.location, cur).href; continue; }
    return { ...r, finalUrl: cur };
  }
  throw new Error("trop de redirections");
}

// ------------------------------------------------------------------ HTML -> blocs -> sections
const ENT = { nbsp: "\u00a0", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  laquo: "«", raquo: "»", hellip: "…", ndash: "–", mdash: "—", euro: "€", deg: "°", middot: "·", bull: "•", times: "×", eacute: "é",
  egrave: "è", ecirc: "ê", euml: "ë", agrave: "à", acirc: "â", ccedil: "ç", icirc: "î", iuml: "ï", ocirc: "ô", ucirc: "û", ugrave: "ù",
  Eacute: "É", Egrave: "È", Agrave: "À", Ccedil: "Ç", oelig: "œ", OElig: "Œ", sup2: "²", sect: "§", shy: "", zwnj: "", thinsp: "\u2009", nnbsp: "\u202f" };
export const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m);
const SKIP = new Set(["script", "style", "noscript", "svg", "nav", "form", "button", "dialog", "template", "iframe", "select", "head", "object", "canvas"]);
const BLOCK = new Set(["p", "div", "section", "article", "main", "ul", "ol", "dl", "dt", "dd", "blockquote", "pre", "figure", "figcaption",
  "table", "thead", "tbody", "tfoot", "header", "footer", "aside", "details", "summary", "address", "caption", "center", "fieldset", "legend"]);
const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "source", "wbr", "col", "area", "base", "embed", "track", "param"]);

/** HTML -> blocs { kind: "h"|"p"|"table", level?, text }. Le contenu principal (<main>, sinon <article>, sinon <body>) seulement. */
export function htmlBlocks(html) {
  const title = decode((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim());
  let h = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of ["main", "article", "body"]) {
    const i = h.search(new RegExp(`<${tag}[\\s>]`, "i"));
    const j = h.toLowerCase().lastIndexOf(`</${tag}>`);
    if (i >= 0 && j > i) { h = h.slice(i, j); break; }
  }
  const blocks = [];
  let buf = "", skip = 0, skipTag = "", heading = null, table = null, row = null, cell = null, listDepth = 0;
  const flush = () => {
    const t = buf.replace(/[ \t\r\n\f\v\u00a0\u202f\u2009\u2007]+/g, " ").trim(); buf = ""; // espaces insécables : espace simple
    if (!t) return;
    if (cell !== null) { cell += (cell ? " " : "") + t; return; }
    if (heading) { heading.text += (heading.text ? " " : "") + t; return; }
    blocks.push({ kind: "p", text: t });
  };
  const re = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>|([^<]+)|</g;
  let m;
  while ((m = re.exec(h))) {
    if (m[3] !== undefined || m[0] === "<") { if (!skip) buf += decode(m[3] ?? "<"); continue; }
    const tag = m[1].toLowerCase(), close = m[0][1] === "/", selfClose = /\/\s*$/.test(m[2]);
    // Zone ignorée (script, nav, élément caché…) : on ne compte que les balises de MÊME nom, ce qui résiste
    // aux balises non fermées (<p>, <li>) à l'intérieur.
    if (skip) { if (tag === skipTag) { if (close) skip--; else if (!selfClose) skip++; } continue; }
    const hidden = !close && /\s(hidden|aria-hidden="true")(\s|=|>|$)/i.test(m[2] + " ");
    if (!close && !selfClose && !VOID.has(tag) && (SKIP.has(tag) || hidden)) { skip = 1; skipTag = tag; continue; }
    if (SKIP.has(tag)) continue;
    if (/^h[1-6]$/.test(tag)) {
      flush();
      if (!close) heading = { kind: "h", level: +tag[1], text: "" };
      else if (heading) { if (heading.text) blocks.push(heading); heading = null; }
      continue;
    }
    if (tag === "table") { flush(); if (!close) table = []; else if (table) { if (table.length) blocks.push({ kind: "table", text: table.join("\n") }); table = null; } continue; }
    if (tag === "tr" && table) { if (!close) row = []; else if (row) { if (row.some((c) => c)) table.push(`| ${row.join(" | ")} |`); row = null; } continue; }
    if ((tag === "td" || tag === "th") && row) { if (!close) { flush(); cell = ""; } else { flush(); row.push((cell ?? "").replace(/\|/g, "/")); cell = null; } continue; }
    if (tag === "li") { flush(); if (!close) buf = "- "; continue; }
    if (tag === "ul" || tag === "ol") { flush(); listDepth += close ? -1 : 1; continue; }
    if (tag === "br") { if (cell !== null || heading) buf += " "; else flush(); continue; }
    if (BLOCK.has(tag)) { flush(); continue; }
  }
  flush();
  return { title, blocks: blocks.filter((b) => b.text !== "-" && b.text !== "- ") };
}

/** Texte de PDF (pdftotext) -> blocs : une section par page, paragraphes séparés par une ligne vide.
 *  Ordre de lecture (pas -layout) : sur deux colonnes, -layout entrelace les lignes et coupe les phrases. */
export function pdfBlocks(buf) {
  const r = spawnSync("pdftotext", ["-q", "-enc", "UTF-8", "-", "-"], { input: buf, encoding: "utf8", maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(r.error?.code === "ENOENT" ? "pdftotext absent (paquet poppler-utils) : PDF illisible" : `PDF illisible : ${r.stderr}`);
  const blocks = [];
  r.stdout.split("\f").forEach((page, i) => {
    if (!page.trim()) return;
    blocks.push({ kind: "h", level: 1, text: `Page ${i + 1}` });
    for (const para of page.split(/\n\s*\n/)) { const t = para.replace(/[ \t]+$/gm, "").trim(); if (t) blocks.push({ kind: "p", text: t }); }
  });
  return { title: "", blocks };
}

/** Blocs -> arbre de sections numérotées (1, 1.2, 1.2.3). La partie avant le premier titre est la section 0. */
export function buildSections(blocks) {
  const sections = [{ id: "0", level: 0, title: "(début de page)", blocks: [] }];
  const stack = []; // [{level, id, childCount}]
  let top = 0;
  for (const b of blocks) {
    if (b.kind !== "h") { sections.at(-1).blocks.push(b); continue; }
    while (stack.length && stack.at(-1).level >= b.level) stack.pop();
    let id;
    if (!stack.length) id = String(++top);
    else { const p = stack.at(-1); id = `${p.id}.${++p.children}`; }
    stack.push({ level: b.level, id, children: 0 });
    sections.push({ id, level: b.level, title: b.text.slice(0, 160), blocks: [] });
  }
  return sections.filter((s) => s.id !== "0" || s.blocks.length);
}
const isUnder = (id, parent) => id === parent || id.startsWith(`${parent}.`);
export const sectionText = (page, id) => page.sections.filter((s) => isUnder(s.id, id))
  .map((s) => [s.id === id ? "" : `${"#".repeat(Math.min(6, s.id.split(".").length + 1))} ${s.id} ${s.title}`, ...s.blocks.map((b) => b.text)].filter(Boolean).join("\n\n")).join("\n\n");
export const pageText = (page) => page.sections.map((s) => [s.title, ...s.blocks.map((b) => b.text)].join("\n")).join("\n");

// ------------------------------------------------------------------ cache
export function cacheDir(cfg, root) { return join(root, cfg.research?.cache ?? ".harness/cache/web"); }
export const cacheKey = (url) => sha(url.replace(/#.*$/, ""), "sha1").slice(0, 20);
/** Page en cache (exploration) ou figée à côté des fiches (pages citées, versionnées). */
export function cachedPage(cfg, root, url) {
  const k = cacheKey(url);
  for (const d of [cacheDir(cfg, root), join(root, cfg.research?.dir ?? "docs/sources", "pages")]) {
    const f = join(d, `${k}.json`);
    if (existsSync(f)) try { return { ...JSON.parse(readFileSync(f, "utf8")), file: f }; } catch {}
  }
  return null;
}
export async function fetchPage(cfg, root, url, { refresh = false } = {}) {
  if (!refresh) { const c = cachedPage(cfg, root, url); if (c) return { ...c, fromCache: true }; }
  const r = await safeGet(url, cfg);
  if (r.status !== 200) throw new Error(`HTTP ${r.status} pour ${url}${r.status === 403 ? " (le site refuse les robots : essaie une autre page officielle)" : ""}`);
  const type = String(r.headers["content-type"] ?? "");
  const isPdf = type.includes("pdf") || r.body.subarray(0, 5).toString() === "%PDF-";
  let parsed;
  if (isPdf) parsed = pdfBlocks(r.body);
  else if (/html|xml/.test(type) || /^\s*</.test(r.body.subarray(0, 200).toString())) parsed = htmlBlocks(r.body.toString("utf8"));
  else parsed = { title: "", blocks: r.body.toString("utf8").split(/\n\s*\n/).map((t) => ({ kind: "p", text: t.trim() })).filter((b) => b.text) };
  const sections = buildSections(parsed.blocks);
  const page = { url, finalUrl: r.finalUrl, fetchedAt: new Date().toISOString(), type: isPdf ? "pdf" : type.split(";")[0], title: parsed.title, sections };
  page.sha256 = sha(pageText(page));
  const d = cacheDir(cfg, root);
  mkdirSync(d, { recursive: true });
  const f = join(d, `${cacheKey(url)}.json`);
  writeFileSync(f, JSON.stringify(page));
  if (r.finalUrl !== url) writeFileSync(join(d, `${cacheKey(r.finalUrl)}.json`), JSON.stringify(page));
  return { ...page, file: f, fromCache: false };
}

// ------------------------------------------------------------------ comparaison de citations et de valeurs
/** Forme comparable : Unicode normalisé, apostrophes et guillemets unifiés, espaces fusionnés, casse ignorée. */
export const normText = (s) => String(s).normalize("NFKC").replace(/[’‘`´]/g, "'").replace(/[«»“”„]/g, '"')
  .replace(/[\u00a0\u202f\u2009\u2007]/g, " ").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
/** Nombres d'un texte, avec les séparateurs de milliers français (11 497) et la virgule décimale (0,5). */
export function numbers(s) {
  const t = String(s).normalize("NFKC").replace(/[\u00a0\u202f\u2009\u2007]/g, " ").replace(/(\d)[ .](?=\d{3}(?!\d))/g, "$1");
  return [...t.matchAll(/\d+(?:,\d+)?/g)].map((m) => String(+m[0].replace(",", ".")));
}

// ------------------------------------------------------------------ fiches de sources
/** Tableau Markdown dont l'en-tête contient ces colonnes -> lignes { colonne: valeur, line }. */
export function parseTable(text, required = ["id", "citation"]) {
  const L = text.split("\n");
  const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  for (let i = 0; i < L.length; i++) {
    if (!L[i].trim().startsWith("|")) continue;
    const head = L[i].split("|").slice(1, -1).map((c) => norm(c).split(/\s+/)[0]);
    if (!required.every((r) => head.includes(r))) continue;
    const rows = [];
    for (let j = i + 1; j < L.length && L[j].trim().startsWith("|"); j++) {
      const cells = L[j].trim().replace(/\\\|/g, "\u0000").split("|").slice(1, -1).map((c) => c.replace(/\u0000/g, "|").trim());
      if (cells.every((c) => /^:?-*:?$/.test(c))) continue;
      rows.push({ ...Object.fromEntries(head.map((h, k) => [h, cells[k] ?? ""])), line: j + 1 });
    }
    return rows;
  }
  return null;
}
/** Section « ## Réponse » d'une fiche faite pour une question : faits qui répondent (F3…) ou « NON TROUVÉE ». */
export function ficheAnswer(text) {
  const sec = String(text).split(/^##\s+Réponse\s*$/m)[1]?.split(/^##\s/m)[0];
  if (sec === undefined) return { present: false, ids: [], notFound: false };
  return { present: true, ids: [...new Set(sec.match(/\bF\d+\b/g) ?? [])], notFound: /NON\s+TROUV/i.test(sec) };
}
export const urlOf = (s) => String(s).match(/https?:\/\/[^\s|)>\]]+/)?.[0]?.replace(/[.,;]+$/, "") ?? null;
/** La citation (fragments séparés par « … » ou « [...] ») se trouve, dans l'ordre, dans le texte de la page. */
export function quoteInPage(quote, page) {
  const flat = (s) => normText(s).replace(/\|/g, " ").replace(/\s+/g, " ");
  const text = flat(pageText(page));
  const frags = String(quote).replace(/^[\s«"“]+|[\s»"”]+$/g, "").split(/\s*[»"”]?\s*[([]?\s*(?:\.\.\.|…)\s*[)\]]?\s*[«"“]?\s*/).map(flat).filter((f) => f.length >= 3);
  if (!frags.length) return false;
  let at = 0;
  for (const f of frags) { const i = text.indexOf(f, at); if (i < 0) return false; at = i + f.length; }
  return true;
}
