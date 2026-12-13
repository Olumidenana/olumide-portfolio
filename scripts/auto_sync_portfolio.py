#!/usr/bin/env python3
"""
Auto-Sync Engine for Olumide Adeyemi-Nana's Engineering Portfolio.

Data Flow:
  GitHub REST API (Olumidenana) -> assets/synced-repos.json -> index.html
  - With PORTFOLIO_SYNC_TOKEN (or local `gh auth token`): queries `/user/repos?affiliation=owner`
    to discover BOTH public and private repositories.
  - With default GITHUB_TOKEN / unauthenticated fallback: queries `/users/Olumidenana/repos`
    for all public repositories while preserving previously recorded private NDA entries.
  - Public repos get live app links (from `homepage`) + GitHub repo links.
  - Private repos get NDA/Private cards (never broken 404 GitHub links) + live app links when present.
"""

import html
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request

REPO_OWNER = "Olumidenana"
WHATSAPP_NUMBER = "2348149640122"
ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INDEX_PATH = os.path.join(ROOT_DIR, "index.html")
CACHE_PATH = os.path.join(ROOT_DIR, "assets", "synced-repos.json")

LEDGER_START = "<!-- AUTO-SYNC:LEDGER:START -->"
LEDGER_END = "<!-- AUTO-SYNC:LEDGER:END -->"
CARDS_START = "<!-- AUTO-SYNC:CARDS:START -->"
CARDS_END = "<!-- AUTO-SYNC:CARDS:END -->"

KNOWN_EXCLUSIONS = {"olumidenana", "olumide-portfolio"}


def get_auth_token():
    """Return (token, can_read_private) based on environment or local gh CLI."""
    pat = os.environ.get("PORTFOLIO_SYNC_TOKEN", "").strip()
    if pat:
        return pat, True

    # Local convenience: if running interactively on dev machine, use `gh auth token`
    if not os.environ.get("GITHUB_ACTIONS"):
        try:
            proc = subprocess.run(
                ["gh", "auth", "token"],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            local_token = proc.stdout.strip()
            if proc.returncode == 0 and local_token:
                return local_token, True
        except Exception:
            pass

    gh_token = os.environ.get("GITHUB_TOKEN", "").strip()
    if gh_token:
        return gh_token, False

    return "", False


def fetch_paginated_json(base_url, headers):
    results = []
    page = 1
    while True:
        sep = "&" if "?" in base_url else "?"
        url = f"{base_url}{sep}per_page=100&page={page}"
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=20) as resp:
            batch = json.loads(resp.read().decode("utf-8"))
        if not isinstance(batch, list) or not batch:
            break
        results.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    return results


def fetch_github_repos():
    """Fetch repositories from GitHub. Returns (repos, included_private)."""
    token, can_read_private = get_auth_token()
    headers = {
        "User-Agent": "Olumide-Portfolio-AutoSync/2.0",
        "Accept": "application/vnd.github+json",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    if can_read_private:
        try:
            url = "https://api.github.com/user/repos?affiliation=owner&sort=pushed"
            repos = fetch_paginated_json(url, headers)
            owned = [
                r
                for r in repos
                if (r.get("owner", {}).get("login") or "").lower() == REPO_OWNER.lower()
            ]
            print(f"Authenticated sync fetched {len(owned)} repositories (public + private) for {REPO_OWNER}.")
            return owned, True
        except Exception as exc:
            print(f"Warning: authenticated /user/repos failed ({exc}); falling back to public endpoint.", file=sys.stderr)

    try:
        url = f"https://api.github.com/users/{REPO_OWNER}/repos?sort=pushed"
        repos = fetch_paginated_json(url, headers)
        print(f"Public sync fetched {len(repos)} public repositories for {REPO_OWNER}.")
        return repos, False
    except Exception as exc:
        print(f"Error fetching GitHub repositories: {exc}", file=sys.stderr)
        return [], False


def strip_auto_sync_blocks(html_content):
    """Remove existing auto-synced sections so we detect only hand-curated repos."""
    cleaned = re.sub(
        re.escape(LEDGER_START) + r".*?" + re.escape(LEDGER_END),
        "",
        html_content,
        flags=re.DOTALL,
    )
    cleaned = re.sub(
        re.escape(CARDS_START) + r".*?" + re.escape(CARDS_END),
        "",
        cleaned,
        flags=re.DOTALL,
    )
    return cleaned


def get_curated_repos_in_portfolio(html_content):
    """Find all repo names already covered by hand-curated entries in index.html."""
    base_html = strip_auto_sync_blocks(html_content)
    found = set(KNOWN_EXCLUSIONS)

    # 1. Explicit GitHub repo links
    for match in re.findall(r"github\.com/Olumidenana/([a-zA-Z0-9\-_.]+)", base_html, re.IGNORECASE):
        found.add(match.lower())

    # 2. Explicit data-repo="..." attributes (covers private curated entries without GitHub links)
    for attr in re.findall(r'data-repo="([^"]+)"', base_html, re.IGNORECASE):
        for name in attr.split():
            found.add(name.strip().lower())

    return found


def normalize_homepage(raw_url):
    trimmed = (raw_url or "").strip()
    if not trimmed:
        return ""
    if not re.match(r"^https?://", trimmed, re.IGNORECASE):
        trimmed = "https://" + trimmed
    # Avoid looping back to the profile root as a "live app"
    if trimmed.rstrip("/").lower() == f"https://github.com/{REPO_OWNER.lower()}":
        return ""
    return trimmed


def load_cached_repos():
    if not os.path.exists(CACHE_PATH):
        return []
    try:
        with open(CACHE_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_cached_repos(records):
    os.makedirs(os.path.dirname(CACHE_PATH), exist_ok=True)
    with open(CACHE_PATH, "w", encoding="utf-8") as f:
        json.dump(records, f, indent=2)
        f.write("\n")


def normalize_repo_record(r):
    return {
        "name": r["name"],
        "private": bool(r.get("private", False)),
        "description": (r.get("description") or "").strip(),
        "language": (r.get("language") or "JavaScript").strip(),
        "homepage": normalize_homepage(r.get("homepage")),
        "html_url": r.get("html_url") or f"https://github.com/{REPO_OWNER}/{r['name']}",
        "stargazers_count": int(r.get("stargazers_count") or 0),
        "pushed_at": (r.get("pushed_at") or "")[:10],
    }


def classify_repo(raw_name, description):
    haystack = f"{raw_name} {description}".lower()
    if any(k in haystack for k in ["trade", "quant", "pay", "flux", "escrow", "deriv", "lean", "sentinel", "gods-eye"]):
        return "fintech", "FINTECH / QUANT"
    if any(k in haystack for k in ["chop", "food", "delivery", "logistics", "dispatch", "rider", "fleet"]):
        return "logistics", "LOGISTICS / POS"
    if any(k in haystack for k in ["ai", "bot", "model", "llm", "speech", "cad", "socratic", "embryo", "telemetry", "3d", "webgl"]):
        return "ai", "AI / DISTRIBUTED"
    return "enterprise", "ENTERPRISE / SYSTEMS"


def format_title(raw_name):
    acronyms = {"ai": "AI", "ict": "ICT", "cad": "CAD", "3d": "3D", "os": "OS", "v3": "v3", "api": "API", "oau": "OAU"}
    parts = re.split(r"[-_]+", raw_name)
    formatted = []
    for word in parts:
        lw = word.lower()
        if lw in acronyms:
            formatted.append(acronyms[lw])
        else:
            formatted.append(word.capitalize())
    return " ".join(formatted)


def render_entries(records, start_idx):
    ledger_rows = []
    blueprint_cards = []
    idx = start_idx

    for r in records:
        idx += 1
        raw_name = r["name"]
        safe_name = html.escape(raw_name, quote=True)
        title = html.escape(format_title(raw_name), quote=True)
        is_private = bool(r.get("private", False))
        desc_text = r.get("description") or (
            f"Private production engineering repository developed by Olumide Adeyemi-Nana ({raw_name}). Architecture & code walkthrough available under NDA."
            if is_private
            else f"Open-source production repository published by Olumide Adeyemi-Nana on github.com/{REPO_OWNER}."
        )
        safe_desc = html.escape(desc_text, quote=True)
        safe_lang = html.escape(r.get("language") or "JavaScript", quote=True)
        safe_pushed = html.escape(r.get("pushed_at") or "Active", quote=True)
        stars = int(r.get("stargazers_count") or 0)
        live_url = normalize_homepage(r.get("homepage"))
        safe_live_url = html.escape(live_url, quote=True)
        safe_live_host = html.escape(re.sub(r"^https?://", "", live_url).rstrip("/"), quote=True) if live_url else ""
        safe_repo_url = html.escape(r.get("html_url") or f"https://github.com/{REPO_OWNER}/{raw_name}", quote=True)

        cat, cat_badge = classify_repo(raw_name, desc_text)
        wa_msg = urllib.parse.quote(f"Hello Olumide, requesting private NDA architecture review for {format_title(raw_name)}.")
        nda_url = f"https://wa.me/{WHATSAPP_NUMBER}?text={wa_msg}"

        visibility = "private" if is_private else "public"
        badge_html = (
            '<span class="px-1.5 py-0.5 text-[9px] font-mono font-bold bg-amber-raw/20 text-amber-raw border border-amber-raw/40 uppercase">PRIVATE NDA</span>'
            if is_private
            else '<span class="px-1.5 py-0.5 text-[9px] font-mono font-bold bg-chlorophyll/20 text-chlorophyll border border-chlorophyll/40 uppercase">AUTO-SYNCED</span>'
        )
        dot_color = "bg-amber-raw" if is_private else "bg-chlorophyll"

        if is_private:
            if live_url:
                primary_href = safe_live_url
                primary_label = "LIVE APP"
                primary_icon = "↗"
            else:
                primary_href = nda_url
                primary_label = "PRIVATE NDA"
                primary_icon = "🔒"
            status_text = f"Private Repository (NDA) · {safe_pushed}"
            artifacts = []
            if live_url:
                artifacts.append(
                    f'<a href="{safe_live_url}" target="_blank" class="text-chlorophyll hover:underline flex items-center gap-1">'
                    f"<span>● Live App: {safe_live_host}</span> ↗</a>"
                )
            artifacts.append(
                f'<a href="{nda_url}" target="_blank" class="text-amber-raw hover:underline flex items-center gap-1">'
                f"<span>● Private Repository: Request NDA Access 🔒</span> ↗</a>"
            )
            artifacts_html = "\n                      ".join(artifacts)
            card_secondary_html = f'<a href="{nda_url}" target="_blank" class="text-xs font-mono text-titanium-muted hover:text-white">PRIVATE NDA 🔒</a>'
            card_runtime_badge = f"{safe_lang} · Private Repository (NDA)"
        else:
            if live_url:
                primary_href = safe_live_url
                primary_label = "LIVE APP"
                primary_icon = "↗"
                status_text = f"Live App + Public Repo · {safe_pushed}"
            else:
                primary_href = safe_repo_url
                primary_label = "GITHUB"
                primary_icon = "↗"
                status_text = f"Public GitHub Repo · {safe_pushed}"
            artifacts = []
            if live_url:
                artifacts.append(
                    f'<a href="{safe_live_url}" target="_blank" class="text-chlorophyll hover:underline flex items-center gap-1">'
                    f"<span>● Live App: {safe_live_host}</span> ↗</a>"
                )
            artifacts.append(
                f'<a href="{safe_repo_url}" target="_blank" class="text-amber-raw hover:underline flex items-center gap-1">'
                f"<span>● GitHub Repo: gh/{REPO_OWNER}/{safe_name}</span> ↗</a>"
            )
            artifacts_html = "\n                      ".join(artifacts)
            card_secondary_html = f'<a href="{safe_repo_url}" target="_blank" class="text-xs font-mono text-titanium-muted hover:text-white">GITHUB ↗</a>'
            card_runtime_badge = f"{safe_lang} · {'Live App + Open Source' if live_url else 'Public GitHub Release'}"

        row = f'''            <!-- {idx:02d}. {safe_name.upper()} ({visibility.upper()} AUTO-SYNC) -->
            <tr class="ledger-row cursor-pointer" data-cat="{cat}" data-repo="{safe_name.lower()}" data-visibility="{visibility}" onclick="toggleDrawer('drawer-{idx}')">
              <td class="p-4 text-amber-raw font-bold">{idx:02d}/</td>
              <td class="p-4">
                <div class="font-bold text-white text-sm font-sans flex items-center gap-2">
                  <span class="scramble-hover">{title}</span>
                  {badge_html}
                  <span class="w-1.5 h-1.5 rounded-full {dot_color}"></span>
                </div>
                <div class="text-[11px] text-titanium-muted font-sans mt-0.5 line-clamp-1">
                  {safe_desc}
                </div>
              </td>
              <td class="p-4 hidden md:table-cell">
                <span class="px-2 py-0.5 bg-amber-raw/10 text-amber-raw border border-amber-raw/30 text-[10px]">{cat_badge}</span>
              </td>
              <td class="p-4 hidden lg:table-cell text-chlorophyll font-bold">
                {status_text}
              </td>
              <td class="p-4 hidden sm:table-cell text-titanium-muted">
                {safe_lang} · GitHub Auto-Sync
              </td>
              <td class="p-4 text-right">
                <a href="{primary_href}" target="_blank" onclick="event.stopPropagation()" class="px-2.5 py-1 bg-black border border-amber-raw text-amber-raw hover:bg-amber-raw hover:text-black font-bold transition-all inline-flex items-center gap-1">
                  <span>{primary_label}</span> <span>{primary_icon}</span>
                </a>
              </td>
            </tr>
            <!-- Drawer {idx:02d} -->
            <tr id="drawer-{idx}" class="hidden bg-[#0A0D14] hairline-b">
              <td colspan="6" class="p-6 space-y-4">
                <div class="grid grid-cols-1 md:grid-cols-3 gap-6 font-mono text-xs">
                  <div class="space-y-1">
                    <span class="text-amber-raw font-bold uppercase tracking-wider">[ SYSTEM OVERVIEW ]</span>
                    <p class="text-titanium-muted text-[11px] leading-relaxed">
                      {safe_desc}
                    </p>
                  </div>
                  <div class="space-y-1">
                    <span class="text-titanium font-bold uppercase tracking-wider">[ RUNTIME SPECIFICATIONS ]</span>
                    <p class="text-titanium-muted text-[11px] leading-relaxed">
                      Primary Language: {safe_lang}. Synced automatically from github.com/{REPO_OWNER}. Last updated: {safe_pushed}.
                    </p>
                  </div>
                  <div class="space-y-2">
                    <span class="text-chlorophyll font-bold uppercase tracking-wider">[ REPOSITORY ARTIFACTS ]</span>
                    <div class="flex flex-col gap-1.5">
                      {artifacts_html}
                    </div>
                  </div>
                </div>
              </td>
            </tr>'''
        ledger_rows.append(row)

        card = f'''        <!-- Blueprint {idx:02d}: {safe_name.upper()} -->
        <div class="blueprint-card p-6 bg-obsidian-card hairline-border crosshair-corner space-y-4 flex flex-col justify-between" data-cat="{cat}" data-repo="{safe_name.lower()}" data-visibility="{visibility}">
          <div class="space-y-3">
            <div class="flex items-center justify-between font-mono text-xs">
              <span class="text-amber-raw font-bold">{idx:02d}/</span>
              <span class="px-2 py-0.5 bg-chlorophyll/10 text-chlorophyll border border-chlorophyll/30 text-[10px]">{cat_badge}</span>
            </div>
            <h4 class="text-xl font-serif text-white">{title}</h4>
            <p class="text-xs text-titanium-muted font-sans leading-relaxed">
              {safe_desc}
            </p>
            <div class="p-2.5 bg-black border border-hairline font-mono text-[11px] text-white font-bold">
              {card_runtime_badge}
            </div>
            <div class="text-[10px] font-mono text-titanium-muted">
              Updated: {safe_pushed} · Stars: {stars}
            </div>
          </div>
          <div class="pt-4 hairline-t border-hairline flex items-center justify-between">
            <a href="{primary_href}" target="_blank" class="px-3 py-1 bg-black border border-amber-raw text-amber-raw hover:bg-amber-raw hover:text-black font-mono font-bold text-xs tactile-key flex items-center gap-1">
              <span>{primary_label}</span> <span>{primary_icon}</span>
            </a>
            {card_secondary_html}
          </div>
        </div>'''
        blueprint_cards.append(card)

    return "\n".join(ledger_rows), "\n".join(blueprint_cards), idx


def update_system_counts(html_content, total_count):
    n = str(total_count)
    replacements = [
        (r"\d+ Shipped Production Systems", f"{n} Shipped Production Systems"),
        (r"<span>\d+ SYSTEMS</span>", f"<span>{n} SYSTEMS</span>"),
        (r"\d+\+? SHIPPED PLATFORMS", f"{n}+ SHIPPED PLATFORMS"),
        (r"\d+ shipped platforms", f"{n} shipped platforms"),
        (r"View \d+ Shipped Systems", f"View {n} Shipped Systems"),
        (r"\d+\+? Live Systems", f"{n}+ Live Systems"),
        (r"CURRENT LOAD: \d+\+? REPOS DEPLOYED", f"CURRENT LOAD: {n} REPOS DEPLOYED"),
        (
            r'<span>\d+\+</span>(\s*<span class="font-accent text-2xl text-titanium">Shipped</span>)',
            rf"<span>{n}+</span>\1",
        ),
        (r"\d+\+? VERIFIED DEPLOYMENTS", f"{n} VERIFIED DEPLOYMENTS"),
        (r"\[1\] ALL \(\d+\)", f"[1] ALL ({n})"),
        (r"powering \d+\+? live production systems", f"powering {n}+ live production systems"),
        (r"any of my \d+\+? production systems", f"any of my {n}+ production systems"),
        (r"\d+\+? Live Production Systems", f"{n}+ Live Production Systems"),
        (r"Type 1-\d+", f"Type 1-{n}"),
    ]
    updated = html_content
    for pattern, repl in replacements:
        updated = re.sub(pattern, repl, updated)
    return updated


def sync_repos():
    with open(INDEX_PATH, "r", encoding="utf-8") as f:
        index_html = f.read()

    if LEDGER_START not in index_html or LEDGER_END not in index_html:
        print(f"Error: Missing {LEDGER_START}/{LEDGER_END} markers in index.html.", file=sys.stderr)
        return False
    if CARDS_START not in index_html or CARDS_END not in index_html:
        print(f"Error: Missing {CARDS_START}/{CARDS_END} markers in index.html.", file=sys.stderr)
        return False

    curated = get_curated_repos_in_portfolio(index_html)
    fetched, included_private = fetch_github_repos()
    if not fetched:
        print("No repositories returned from GitHub; keeping existing portfolio untouched.")
        return False

    # Build normalized list of non-fork, non-archived, non-curated repos from GitHub
    live_by_name = {}
    for r in fetched:
        if r.get("fork") or r.get("archived"):
            continue
        key = r["name"].lower()
        if key in curated:
            continue
        live_by_name[key] = normalize_repo_record(r)

    # Preserve previously synced private NDA entries when running in public-only mode
    if not included_private:
        for cached in load_cached_repos():
            key = cached.get("name", "").lower()
            if cached.get("private") and key not in curated and key not in live_by_name:
                live_by_name[key] = cached

    synced_records = sorted(
        live_by_name.values(),
        key=lambda item: (item.get("pushed_at") or "", item["name"].lower()),
        reverse=True,
    )

    # Count curated ledger rows outside the AUTO-SYNC block
    base_html = strip_auto_sync_blocks(index_html)
    curated_row_count = len(re.findall(r'class="ledger-row\b', base_html))

    ledger_block, cards_block, total_count = render_entries(synced_records, curated_row_count)

    new_ledger_section = f"{LEDGER_START}\n{ledger_block}\n            {LEDGER_END}"
    new_cards_section = f"{CARDS_START}\n{cards_block}\n        {CARDS_END}"

    updated_html = re.sub(
        re.escape(LEDGER_START) + r".*?" + re.escape(LEDGER_END),
        lambda _: new_ledger_section,
        index_html,
        flags=re.DOTALL,
    )
    updated_html = re.sub(
        re.escape(CARDS_START) + r".*?" + re.escape(CARDS_END),
        lambda _: new_cards_section,
        updated_html,
        flags=re.DOTALL,
    )
    updated_html = update_system_counts(updated_html, total_count)

    save_cached_repos(synced_records)

    changed = updated_html != index_html
    if changed:
        with open(INDEX_PATH, "w", encoding="utf-8") as f:
            f.write(updated_html)
        pub_count = sum(1 for r in synced_records if not r.get("private"))
        priv_count = sum(1 for r in synced_records if r.get("private"))
        print(
            f"Synced {len(synced_records)} additional repositories "
            f"({pub_count} public, {priv_count} private NDA). "
            f"Total portfolio systems: {total_count}."
        )
    else:
        print(f"Portfolio already up to date ({total_count} total systems).")

    return True


if __name__ == "__main__":
    ok = sync_repos()
    sys.exit(0 if ok else 1)
