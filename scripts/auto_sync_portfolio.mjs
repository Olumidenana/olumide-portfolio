#!/usr/bin/env node
/**
 * Auto-Sync Engine for Olumide Adeyemi-Nana's Engineering Portfolio.
 *
 * Data Flow:
 *   GitHub REST API (Olumidenana) -> assets/synced-repos.json -> index.html
 *   - With PORTFOLIO_SYNC_TOKEN (or local `gh auth token`): queries `/user/repos?affiliation=owner`
 *     to discover BOTH public and private repositories.
 *   - With default GITHUB_TOKEN / unauthenticated fallback: queries `/users/Olumidenana/repos`
 *     for all public repositories while preserving previously recorded private NDA entries.
 *   - Public repos get live app links (from `homepage`) + GitHub repo links.
 *   - Private repos get NDA/Private cards (never broken 404 GitHub links) + live app links when present.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_OWNER = "Olumidenana";
const WHATSAPP_NUMBER = "2348149640122";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.dirname(__dirname);
const INDEX_PATH = path.join(ROOT_DIR, "index.html");
const CACHE_PATH = path.join(ROOT_DIR, "assets", "synced-repos.json");

const LEDGER_START = "<!-- AUTO-SYNC:LEDGER:START -->";
const LEDGER_END = "<!-- AUTO-SYNC:LEDGER:END -->";
const CARDS_START = "<!-- AUTO-SYNC:CARDS:START -->";
const CARDS_END = "<!-- AUTO-SYNC:CARDS:END -->";

const KNOWN_EXCLUSIONS = new Set(["olumidenana", "olumide-portfolio"]);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getAuthToken() {
  const pat = (process.env.PORTFOLIO_SYNC_TOKEN || "").trim();
  if (pat) return { token: pat, canReadPrivate: true };

  if (!process.env.GITHUB_ACTIONS) {
    try {
      const localToken = execFileSync("gh", ["auth", "token"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
      }).trim();
      if (localToken) return { token: localToken, canReadPrivate: true };
    } catch {
      // Ignore if gh CLI is unavailable
    }
  }

  const ghToken = (process.env.GITHUB_TOKEN || "").trim();
  if (ghToken) return { token: ghToken, canReadPrivate: false };

  return { token: "", canReadPrivate: false };
}

async function fetchPaginatedJson(baseUrl, headers) {
  const results = [];
  let page = 1;
  while (true) {
    const sep = baseUrl.includes("?") ? "&" : "?";
    const url = `${baseUrl}${sep}per_page=100&page=${page}`;
    const res = await fetch(url, { headers });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    results.push(...batch);
    if (batch.length < 100) break;
    page += 1;
  }
  return results;
}

async function fetchGitHubRepos() {
  const { token, canReadPrivate } = getAuthToken();
  const headers = {
    "User-Agent": "Olumide-Portfolio-AutoSync/2.0",
    Accept: "application/vnd.github+json",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  if (canReadPrivate) {
    try {
      const repos = await fetchPaginatedJson(
        "https://api.github.com/user/repos?affiliation=owner&sort=pushed",
        headers
      );
      const owned = repos.filter(
        (r) => (r?.owner?.login || "").toLowerCase() === REPO_OWNER.toLowerCase()
      );
      console.log(
        `Authenticated sync fetched ${owned.length} repositories (public + private) for ${REPO_OWNER}.`
      );
      return { repos: owned, includedPrivate: true };
    } catch (err) {
      console.warn(
        `Warning: authenticated /user/repos failed (${err.message}); falling back to public endpoint.`
      );
    }
  }

  try {
    const repos = await fetchPaginatedJson(
      `https://api.github.com/users/${REPO_OWNER}/repos?sort=pushed`,
      headers
    );
    console.log(`Public sync fetched ${repos.length} public repositories for ${REPO_OWNER}.`);
    return { repos, includedPrivate: false };
  } catch (err) {
    console.error(`Error fetching GitHub repositories: ${err.message}`);
    return { repos: [], includedPrivate: false };
  }
}

function stripAutoSyncBlocks(htmlContent) {
  const ledgerRe = new RegExp(`${escapeRegex(LEDGER_START)}[\\s\\S]*?${escapeRegex(LEDGER_END)}`, "g");
  const cardsRe = new RegExp(`${escapeRegex(CARDS_START)}[\\s\\S]*?${escapeRegex(CARDS_END)}`, "g");
  return htmlContent.replace(ledgerRe, "").replace(cardsRe, "");
}

function getCuratedReposInPortfolio(htmlContent) {
  const baseHtml = stripAutoSyncBlocks(htmlContent);
  const found = new Set(KNOWN_EXCLUSIONS);

  const linkRe = /github\.com\/Olumidenana\/([a-zA-Z0-9\-_.]+)/gi;
  for (const match of baseHtml.matchAll(linkRe)) {
    found.add(match[1].toLowerCase());
  }

  const dataRepoRe = /data-repo="([^"]+)"/gi;
  for (const match of baseHtml.matchAll(dataRepoRe)) {
    for (const name of match[1].split(/\s+/)) {
      if (name.trim()) found.add(name.trim().toLowerCase());
    }
  }

  return found;
}

function normalizeHomepage(rawUrl) {
  let trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  if (!/^https?:\/\//i.test(trimmed)) trimmed = `https://${trimmed}`;
  if (trimmed.replace(/\/+$/, "").toLowerCase() === `https://github.com/${REPO_OWNER.toLowerCase()}`) {
    return "";
  }
  return trimmed;
}

function loadCachedRepos() {
  if (!fs.existsSync(CACHE_PATH)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveCachedRepos(records) {
  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
  fs.writeFileSync(CACHE_PATH, `${JSON.stringify(records, null, 2)}\n`, "utf8");
}

function normalizeRepoRecord(r) {
  return {
    name: r.name,
    private: Boolean(r.private),
    description: String(r.description || "").trim(),
    language: String(r.language || "JavaScript").trim(),
    homepage: normalizeHomepage(r.homepage),
    html_url: r.html_url || `https://github.com/${REPO_OWNER}/${r.name}`,
    stargazers_count: Number(r.stargazers_count || 0),
    pushed_at: String(r.pushed_at || "").slice(0, 10),
  };
}

function classifyRepo(rawName, description) {
  const haystack = `${rawName} ${description}`.toLowerCase();
  if (/(trade|quant|pay|flux|escrow|deriv|lean|sentinel|gods-eye)/.test(haystack)) {
    return ["fintech", "FINTECH / QUANT"];
  }
  if (/(chop|food|delivery|logistics|dispatch|rider|fleet)/.test(haystack)) {
    return ["logistics", "LOGISTICS / POS"];
  }
  if (/(ai|bot|model|llm|speech|cad|socratic|embryo|telemetry|3d|webgl)/.test(haystack)) {
    return ["ai", "AI / DISTRIBUTED"];
  }
  return ["enterprise", "ENTERPRISE / SYSTEMS"];
}

function formatTitle(rawName) {
  const acronyms = {
    ai: "AI",
    ict: "ICT",
    cad: "CAD",
    "3d": "3D",
    os: "OS",
    v3: "v3",
    api: "API",
    oau: "OAU",
  };
  return rawName
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => {
      const lw = word.toLowerCase();
      return acronyms[lw] || word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function renderEntries(records, startIdx) {
  const ledgerRows = [];
  const blueprintCards = [];
  let idx = startIdx;

  for (const r of records) {
    idx += 1;
    const idxPad = String(idx).padStart(2, "0");
    const rawName = r.name;
    const safeName = escapeHtml(rawName);
    const plainTitle = formatTitle(rawName);
    const title = escapeHtml(plainTitle);
    const isPrivate = Boolean(r.private);
    const descText =
      r.description ||
      (isPrivate
        ? `Private production engineering repository developed by Olumide Adeyemi-Nana (${rawName}). Architecture & code walkthrough available under NDA.`
        : `Open-source production repository published by Olumide Adeyemi-Nana on github.com/${REPO_OWNER}.`);
    const safeDesc = escapeHtml(descText);
    const safeLang = escapeHtml(r.language || "JavaScript");
    const safePushed = escapeHtml(r.pushed_at || "Active");
    const stars = Number(r.stargazers_count || 0);
    const liveUrl = normalizeHomepage(r.homepage);
    const safeLiveUrl = escapeHtml(liveUrl);
    const safeLiveHost = liveUrl
      ? escapeHtml(liveUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, ""))
      : "";
    const safeRepoUrl = escapeHtml(r.html_url || `https://github.com/${REPO_OWNER}/${rawName}`);

    const [cat, catBadge] = classifyRepo(rawName, descText);
    const waMsg = encodeURIComponent(
      `Hello Olumide, requesting private NDA architecture review for ${plainTitle}.`
    );
    const ndaUrl = `https://wa.me/${WHATSAPP_NUMBER}?text=${waMsg}`;

    const visibility = isPrivate ? "private" : "public";
    const badgeHtml = isPrivate
      ? '<span class="px-1.5 py-0.5 text-[9px] font-mono font-bold bg-amber-raw/20 text-amber-raw border border-amber-raw/40 uppercase">PRIVATE NDA</span>'
      : '<span class="px-1.5 py-0.5 text-[9px] font-mono font-bold bg-chlorophyll/20 text-chlorophyll border border-chlorophyll/40 uppercase">AUTO-SYNCED</span>';
    const dotColor = isPrivate ? "bg-amber-raw" : "bg-chlorophyll";

    let primaryHref;
    let primaryLabel;
    let primaryIcon;
    let statusText;
    let artifactsHtml;
    let cardSecondaryHtml;
    let cardRuntimeBadge;

    if (isPrivate) {
      if (liveUrl) {
        primaryHref = safeLiveUrl;
        primaryLabel = "LIVE APP";
        primaryIcon = "↗";
      } else {
        primaryHref = ndaUrl;
        primaryLabel = "PRIVATE NDA";
        primaryIcon = "🔒";
      }
      statusText = `Private Repository (NDA) · ${safePushed}`;
      const artifacts = [];
      if (liveUrl) {
        artifacts.push(
          `<a href="${safeLiveUrl}" target="_blank" class="text-chlorophyll hover:underline flex items-center gap-1"><span>● Live App: ${safeLiveHost}</span> ↗</a>`
        );
      }
      artifacts.push(
        `<a href="${ndaUrl}" target="_blank" class="text-amber-raw hover:underline flex items-center gap-1"><span>● Private Repository: Request NDA Access 🔒</span> ↗</a>`
      );
      artifactsHtml = artifacts.join("\n                      ");
      cardSecondaryHtml = `<a href="${ndaUrl}" target="_blank" class="text-xs font-mono text-titanium-muted hover:text-white">PRIVATE NDA 🔒</a>`;
      cardRuntimeBadge = `${safeLang} · Private Repository (NDA)`;
    } else {
      if (liveUrl) {
        primaryHref = safeLiveUrl;
        primaryLabel = "LIVE APP";
        primaryIcon = "↗";
        statusText = `Live App + Public Repo · ${safePushed}`;
      } else {
        primaryHref = safeRepoUrl;
        primaryLabel = "GITHUB";
        primaryIcon = "↗";
        statusText = `Public GitHub Repo · ${safePushed}`;
      }
      const artifacts = [];
      if (liveUrl) {
        artifacts.push(
          `<a href="${safeLiveUrl}" target="_blank" class="text-chlorophyll hover:underline flex items-center gap-1"><span>● Live App: ${safeLiveHost}</span> ↗</a>`
        );
      }
      artifacts.push(
        `<a href="${safeRepoUrl}" target="_blank" class="text-amber-raw hover:underline flex items-center gap-1"><span>● GitHub Repo: gh/${REPO_OWNER}/${safeName}</span> ↗</a>`
      );
      artifactsHtml = artifacts.join("\n                      ");
      cardSecondaryHtml = `<a href="${safeRepoUrl}" target="_blank" class="text-xs font-mono text-titanium-muted hover:text-white">GITHUB ↗</a>`;
      cardRuntimeBadge = `${safeLang} · ${liveUrl ? "Live App + Open Source" : "Public GitHub Release"}`;
    }

    ledgerRows.push(`            <!-- ${idxPad}. ${safeName.toUpperCase()} (${visibility.toUpperCase()} AUTO-SYNC) -->
            <tr class="ledger-row cursor-pointer" data-cat="${cat}" data-repo="${safeName.toLowerCase()}" data-visibility="${visibility}" onclick="toggleDrawer('drawer-${idx}')">
              <td class="p-4 text-amber-raw font-bold">${idxPad}/</td>
              <td class="p-4">
                <div class="font-bold text-white text-sm font-sans flex items-center gap-2">
                  <span class="scramble-hover">${title}</span>
                  ${badgeHtml}
                  <span class="w-1.5 h-1.5 rounded-full ${dotColor}"></span>
                </div>
                <div class="text-[11px] text-titanium-muted font-sans mt-0.5 line-clamp-1">
                  ${safeDesc}
                </div>
              </td>
              <td class="p-4 hidden md:table-cell">
                <span class="px-2 py-0.5 bg-amber-raw/10 text-amber-raw border border-amber-raw/30 text-[10px]">${catBadge}</span>
              </td>
              <td class="p-4 hidden lg:table-cell text-chlorophyll font-bold">
                ${statusText}
              </td>
              <td class="p-4 hidden sm:table-cell text-titanium-muted">
                ${safeLang} · GitHub Auto-Sync
              </td>
              <td class="p-4 text-right">
                <a href="${primaryHref}" target="_blank" onclick="event.stopPropagation()" class="px-2.5 py-1 bg-black border border-amber-raw text-amber-raw hover:bg-amber-raw hover:text-black font-bold transition-all inline-flex items-center gap-1">
                  <span>${primaryLabel}</span> <span>${primaryIcon}</span>
                </a>
              </td>
            </tr>
            <!-- Drawer ${idxPad} -->
            <tr id="drawer-${idx}" class="hidden bg-[#0A0D14] hairline-b">
              <td colspan="6" class="p-6 space-y-4">
                <div class="grid grid-cols-1 md:grid-cols-3 gap-6 font-mono text-xs">
                  <div class="space-y-1">
                    <span class="text-amber-raw font-bold uppercase tracking-wider">[ SYSTEM OVERVIEW ]</span>
                    <p class="text-titanium-muted text-[11px] leading-relaxed">
                      ${safeDesc}
                    </p>
                  </div>
                  <div class="space-y-1">
                    <span class="text-titanium font-bold uppercase tracking-wider">[ RUNTIME SPECIFICATIONS ]</span>
                    <p class="text-titanium-muted text-[11px] leading-relaxed">
                      Primary Language: ${safeLang}. Synced automatically from github.com/${REPO_OWNER}. Last updated: ${safePushed}.
                    </p>
                  </div>
                  <div class="space-y-2">
                    <span class="text-chlorophyll font-bold uppercase tracking-wider">[ REPOSITORY ARTIFACTS ]</span>
                    <div class="flex flex-col gap-1.5">
                      ${artifactsHtml}
                    </div>
                  </div>
                </div>
              </td>
            </tr>`);

    blueprintCards.push(`        <!-- Blueprint ${idxPad}: ${safeName.toUpperCase()} -->
        <div class="blueprint-card p-6 bg-obsidian-card hairline-border crosshair-corner space-y-4 flex flex-col justify-between" data-cat="${cat}" data-repo="${safeName.toLowerCase()}" data-visibility="${visibility}">
          <div class="space-y-3">
            <div class="flex items-center justify-between font-mono text-xs">
              <span class="text-amber-raw font-bold">${idxPad}/</span>
              <span class="px-2 py-0.5 bg-chlorophyll/10 text-chlorophyll border border-chlorophyll/30 text-[10px]">${catBadge}</span>
            </div>
            <h4 class="text-xl font-serif text-white">${title}</h4>
            <p class="text-xs text-titanium-muted font-sans leading-relaxed">
              ${safeDesc}
            </p>
            <div class="p-2.5 bg-black border border-hairline font-mono text-[11px] text-white font-bold">
              ${cardRuntimeBadge}
            </div>
            <div class="text-[10px] font-mono text-titanium-muted">
              Updated: ${safePushed} · Stars: ${stars}
            </div>
          </div>
          <div class="pt-4 hairline-t border-hairline flex items-center justify-between">
            <a href="${primaryHref}" target="_blank" class="px-3 py-1 bg-black border border-amber-raw text-amber-raw hover:bg-amber-raw hover:text-black font-mono font-bold text-xs tactile-key flex items-center gap-1">
              <span>${primaryLabel}</span> <span>${primaryIcon}</span>
            </a>
            ${cardSecondaryHtml}
          </div>
        </div>`);
  }

  return {
    ledgerBlock: ledgerRows.join("\n"),
    cardsBlock: blueprintCards.join("\n"),
    totalCount: idx,
  };
}

function updateSystemCounts(htmlContent, totalCount) {
  const n = String(totalCount);
  const replacements = [
    [/\d+ Shipped Production Systems/g, `${n} Shipped Production Systems`],
    [/<span>\d+ SYSTEMS<\/span>/g, `<span>${n} SYSTEMS</span>`],
    [/\d+\+? SHIPPED PLATFORMS/g, `${n}+ SHIPPED PLATFORMS`],
    [/\d+ shipped platforms/g, `${n} shipped platforms`],
    [/View \d+ Shipped Systems/g, `View ${n} Shipped Systems`],
    [/\d+\+? Live Systems/g, `${n}+ Live Systems`],
    [/CURRENT LOAD: \d+\+? REPOS DEPLOYED/g, `CURRENT LOAD: ${n} REPOS DEPLOYED`],
    [
      /<span>\d+\+<\/span>(\s*<span class="font-accent text-2xl text-titanium">Shipped<\/span>)/g,
      `<span>${n}+</span>$1`,
    ],
    [/\d+\+? VERIFIED DEPLOYMENTS/g, `${n} VERIFIED DEPLOYMENTS`],
    [/\[1\] ALL \(\d+\)/g, `[1] ALL (${n})`],
    [/powering \d+\+? live production systems/g, `powering ${n}+ live production systems`],
    [/any of my \d+\+? production systems/g, `any of my ${n}+ production systems`],
    [/\d+\+? Live Production Systems/g, `${n}+ Live Production Systems`],
    [/Type 1-\d+/g, `Type 1-${n}`],
  ];

  let updated = htmlContent;
  for (const [pattern, repl] of replacements) {
    updated = updated.replace(pattern, repl);
  }
  return updated;
}

async function syncRepos() {
  const indexHtml = fs.readFileSync(INDEX_PATH, "utf8");

  if (!indexHtml.includes(LEDGER_START) || !indexHtml.includes(LEDGER_END)) {
    console.error(`Error: Missing ${LEDGER_START}/${LEDGER_END} markers in index.html.`);
    process.exit(1);
  }
  if (!indexHtml.includes(CARDS_START) || !indexHtml.includes(CARDS_END)) {
    console.error(`Error: Missing ${CARDS_START}/${CARDS_END} markers in index.html.`);
    process.exit(1);
  }

  const curated = getCuratedReposInPortfolio(indexHtml);
  const { repos: fetched, includedPrivate } = await fetchGitHubRepos();
  if (fetched.length === 0) {
    console.error("No repositories returned from GitHub; keeping existing portfolio untouched.");
    process.exit(1);
  }

  const liveByName = new Map();
  for (const r of fetched) {
    if (r.fork || r.archived) continue;
    const key = r.name.toLowerCase();
    if (curated.has(key)) continue;
    liveByName.set(key, normalizeRepoRecord(r));
  }

  // Preserve previously synced private NDA entries when running in public-only mode
  if (!includedPrivate) {
    for (const cached of loadCachedRepos()) {
      const key = String(cached?.name || "").toLowerCase();
      if (cached?.private && key && !curated.has(key) && !liveByName.has(key)) {
        liveByName.set(key, cached);
      }
    }
  }

  const syncedRecords = Array.from(liveByName.values()).sort((a, b) => {
    const dateCmp = String(b.pushed_at || "").localeCompare(String(a.pushed_at || ""));
    if (dateCmp !== 0) return dateCmp;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });

  const baseHtml = stripAutoSyncBlocks(indexHtml);
  const curatedRowCount = (baseHtml.match(/class="ledger-row\b/g) || []).length;

  const { ledgerBlock, cardsBlock, totalCount } = renderEntries(syncedRecords, curatedRowCount);

  const ledgerRe = new RegExp(`${escapeRegex(LEDGER_START)}[\\s\\S]*?${escapeRegex(LEDGER_END)}`);
  const cardsRe = new RegExp(`${escapeRegex(CARDS_START)}[\\s\\S]*?${escapeRegex(CARDS_END)}`);

  let updatedHtml = indexHtml.replace(
    ledgerRe,
    () => `${LEDGER_START}\n${ledgerBlock}\n            ${LEDGER_END}`
  );
  updatedHtml = updatedHtml.replace(
    cardsRe,
    () => `${CARDS_START}\n${cardsBlock}\n        ${CARDS_END}`
  );
  updatedHtml = updateSystemCounts(updatedHtml, totalCount);

  saveCachedRepos(syncedRecords);

  if (updatedHtml !== indexHtml) {
    fs.writeFileSync(INDEX_PATH, updatedHtml, "utf8");
    const pubCount = syncedRecords.filter((r) => !r.private).length;
    const privCount = syncedRecords.filter((r) => r.private).length;
    console.log(
      `Synced ${syncedRecords.length} additional repositories (${pubCount} public, ${privCount} private NDA). Total portfolio systems: ${totalCount}.`
    );
  } else {
    console.log(`Portfolio already up to date (${totalCount} total systems).`);
  }
}

syncRepos().catch((err) => {
  console.error(err);
  process.exit(1);
});
