"""
Paperdana Notes Link Rewriter Engine
Handles precise parsing and rewriting of internal memo deep links during cross-library imports/merges.

Supported Link Syntaxes:
- Wiki-link with page: [[ID#page]], [[IDㅍpage]], [[ID#page-range]]
- Wiki-link with label: [[ID#page|label]], [[label|ID#page]], [[ID|label]], [[label|ID]]
- Wiki-link paper only: [[ID]]
- Markdown link: [label](ID#page), [label](IDㅍpage), [label](ID)

Untouched / Preserved Syntaxes:
- Contextual relative page links: [[#page]], [[ㅍpage]], [#page], [ㅍpage]
- Code blocks (```...```) and inline code (`...`)
- Web URLs (https://..., mailto:...)
"""

import re
from typing import Dict, Set, Optional, Tuple, Any


_RE_CODE_BLOCK = re.compile(r'(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)')
_RE_WIKILINK = re.compile(r'\[\[([^\]]+)\]\]')
_RE_MDLINK = re.compile(r'\[([^\]]+)\]\(([^)]+)\)')

# Target match patterns
_RE_TARGET_PAGE = re.compile(r'^(\d+)([#ㅍ])(\d+(?:[-~]\d+)?)$')
_RE_TARGET_PAPER_ONLY = re.compile(r'^(\d+)$')
_RE_RELATIVE_PAGE = re.compile(r'^[#ㅍ](\d+(?:[-~]\d+)?)$')


def _rewrite_target_string(target_str: str, id_map: Dict[int, int]) -> Tuple[str, bool]:
    """
    Attempts to rewrite a link target string if its paper ID is in id_map.
    Returns (rewritten_target, was_rewritten).
    """
    s = target_str.strip()
    if not s:
        return target_str, False

    # Relative page link: e.g. #10, ㅍ10 (leave untouched)
    if _RE_RELATIVE_PAGE.match(s):
        return target_str, False

    # Cross-paper link with page: e.g. 5#10, 5ㅍ10-12
    m_page = _RE_TARGET_PAGE.match(s)
    if m_page:
        old_id = int(m_page.group(1))
        sep = m_page.group(2)
        page_spec = m_page.group(3)
        if old_id in id_map:
            new_id = id_map[old_id]
            return f"{new_id}{sep}{page_spec}", True
        return target_str, False

    # Paper only link: e.g. 5
    m_paper = _RE_TARGET_PAPER_ONLY.match(s)
    if m_paper:
        old_id = int(m_paper.group(1))
        if old_id in id_map:
            new_id = id_map[old_id]
            return str(new_id), True
        return target_str, False

    return target_str, False


def extract_referenced_paper_ids(text: str) -> Set[int]:
    """
    Extracts all explicit foreign paper IDs referenced in the markdown text.
    Ignores code blocks and relative page links (#10).
    """
    if not text or not isinstance(text, str):
        return set()

    # Mask out code blocks
    masked_text = _RE_CODE_BLOCK.sub('', text)
    found_ids: Set[int] = set()

    # 1. Wiki-links
    for match in _RE_WIKILINK.finditer(masked_text):
        inner = match.group(1)
        parts = [p.strip() for p in inner.split('|')]
        for p in (parts[0], parts[-1] if len(parts) > 1 else None):
            if not p:
                continue
            m_pg = _RE_TARGET_PAGE.match(p)
            if m_pg:
                found_ids.add(int(m_pg.group(1)))
                break
            m_pp = _RE_TARGET_PAPER_ONLY.match(p)
            if m_pp:
                found_ids.add(int(m_pp.group(1)))
                break

    # 2. Markdown links
    for match in _RE_MDLINK.finditer(masked_text):
        url = match.group(2).strip()
        m_pg = _RE_TARGET_PAGE.match(url)
        if m_pg:
            found_ids.add(int(m_pg.group(1)))
            continue
        m_pp = _RE_TARGET_PAPER_ONLY.match(url)
        if m_pp:
            found_ids.add(int(m_pp.group(1)))

    return found_ids


def rewrite_memo_links(text: str, id_map: Dict[int, int]) -> str:
    """
    Rewrites all internal memo links matching IDs in id_map.
    Guarantees:
    - Code blocks and inline code are 100% preserved.
    - Relative page links (#10, ㅍ10) are preserved.
    - Labels and display text are preserved without falsy alterations.
    - Non-mapped IDs remain untouched.
    """
    if not text or not isinstance(text, str) or not id_map:
        return text or ""

    stashed_code: list = []

    def _stash_code(m):
        stashed_code.append(m.group(0))
        return f"\x00__STASHED_CODE_{len(stashed_code) - 1}__\x00"

    # Step 1: Stash code blocks and inline code
    working_text = _RE_CODE_BLOCK.sub(_stash_code, text)

    # Step 2: Rewrite Wiki-links [[target]] or [[target|label]] or [[label|target]]
    def _replace_wikilink(m):
        inner = m.group(1)
        parts = inner.split('|')

        if len(parts) == 1:
            raw_target = parts[0]
            new_target, changed = _rewrite_target_string(raw_target, id_map)
            if changed:
                return f"[[{new_target}]]"
            return m.group(0)

        # Multi-part wikilink: [[p1|p2]]
        p1 = parts[0]
        p2 = '|'.join(parts[1:])

        # Try p1 as target first
        new_target, changed = _rewrite_target_string(p1, id_map)
        if changed:
            return f"[[{new_target}|{p2}]]"

        # Try p2 as target (reverse label/target syntax)
        new_target, changed = _rewrite_target_string(p2, id_map)
        if changed:
            return f"[[{p1}|{new_target}]]"

        return m.group(0)

    working_text = _RE_WIKILINK.sub(_replace_wikilink, working_text)

    # Step 3: Rewrite Markdown links [text](target)
    def _replace_mdlink(m):
        link_text = m.group(1)
        url = m.group(2)
        new_target, changed = _rewrite_target_string(url, id_map)
        if changed:
            return f"[{link_text}]({new_target})"
        return m.group(0)

    working_text = _RE_MDLINK.sub(_replace_mdlink, working_text)

    # Step 4: Restore stashed code blocks
    def _restore_code(m):
        idx = int(m.group(1))
        return stashed_code[idx]

    restored_text = re.sub(r'\x00__STASHED_CODE_(\d+)__\x00', _restore_code, working_text)
    return restored_text

