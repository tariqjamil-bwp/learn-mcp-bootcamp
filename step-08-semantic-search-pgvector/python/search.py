"""Step 08, Python study twin: search by meaning (src/search-core.ts, policy-text.ts, embed-core.ts).

NOT deployed or submitted (TypeScript + pgvector on Neon + Workers AI is the deliverable). The ideas:

  embedding          -> a list of 1,024 numbers per text; similar meaning = similar direction
  pgvector "<=>"     -> cosine distance; similarity = 1 - distance
  threshold          -> below it we ABSTAIN instead of returning the closest wrong passage
  org_id filter      -> a company only ever searches its own passages
  test embedder      -> hash words into 1,024 slots (repeatable, NOT real meaning; for tests only)

No numpy needed: cosine similarity on plain lists is enough to learn the idea.
"""
from __future__ import annotations

import math
import re
import struct  # noqa: F401  (kept for learners who want to pack vectors later)
import unicodedata
from dataclasses import dataclass

DIMENSIONS = 1024
POLICY_THRESHOLD = 0.55   # tuned on the real bge-m3 run in step 08 (correct >= 0.624, off-topic <= 0.471)
POLICY_LIMIT = 3
MAX_RULES = 200
MAX_RULE_CHARS = 1000


# ---- embeddings ---------------------------------------------------------------------------
def test_embed_text(text: str) -> list[float]:
    """Same text -> same vector; shared words -> close vectors. Not real meaning."""
    vec = [0.0] * DIMENSIONS
    for word in re.findall(r"[^\W_]+", text.lower()):
        h = 0x811C9DC5                                    # FNV-1a, 32 bit
        units = word.encode("utf-16-le")                  # JS charCodeAt walks UTF-16 code units
        for i in range(0, len(units), 2):
            code = units[i] | (units[i + 1] << 8)
            h = ((h ^ code) * 0x01000193) & 0xFFFFFFFF
        vec[h % DIMENSIONS] += 1
    length = math.sqrt(sum(x * x for x in vec))
    if length == 0:
        vec[0] = 1.0                                      # a text with no words still needs a direction
        return vec
    return [x / length for x in vec]


def check_vectors(texts: list[str], vectors) -> list[list[float]]:
    if not isinstance(vectors, list):
        raise ValueError("The embedding model returned no vectors.")
    if len(vectors) != len(texts):
        raise ValueError(f"The embedding model returned {len(vectors)} vectors for {len(texts)} texts.")
    for i, v in enumerate(vectors):
        if not isinstance(v, list) or len(v) != DIMENSIONS:
            raise ValueError(f"Vector {i} must have {DIMENSIONS} numbers.")
        if not all(isinstance(x, (int, float)) and math.isfinite(x) for x in v):
            raise ValueError(f"Vector {i} contains a value that is not a finite number.")
    return vectors


def cosine_similarity(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


# ---- policy text -> passages ----------------------------------------------------------------
@dataclass
class Passage:
    line: int
    content: str


def split_rules(text: str, max_rules: int = MAX_RULES, max_rule_chars: int = MAX_RULE_CHARS) -> tuple[str, list[Passage]]:
    """'# Title' then '1. rule' lines, numbered from 1 with no gaps. The number is what an answer cites."""
    title, passages = "", []
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#"):
            title = title or line.lstrip("#").strip()
            continue
        m = re.match(r"^(\d+)\.\s+(.+)$", line)
        if not m:
            raise ValueError(f'Not a numbered rule ("1. text"): {line[:60]}')
        number = int(m.group(1))
        if number != len(passages) + 1:
            raise ValueError(f"Rule numbers must go 1, 2, 3 with no gaps; found {number} after {len(passages)}.")
        if len(m.group(2)) > max_rule_chars:
            raise ValueError(f"Rule {number} is longer than {max_rule_chars} characters.")
        passages.append(Passage(number, m.group(2)))
    if not passages:
        raise ValueError("The document has no rules.")
    if len(passages) > max_rules:
        raise ValueError(f"The document has more than {max_rules} rules. Split it into two documents.")
    return title or "Untitled", passages


def title_to_slug(title: str) -> str:
    """'Returns Policy!' -> 'returns-policy'. '' when nothing Latin is left: the caller must refuse that."""
    t = unicodedata.normalize("NFKD", title)
    t = "".join(c for c in t if not unicodedata.combining(c)).lower()
    t = re.sub(r"[^a-z0-9]+", "-", t).strip("-")[:60]
    return t.rstrip("-")


# ---- search: company filter + threshold + abstain --------------------------------------------
@dataclass
class StoredPassage:
    org_id: str
    document_id: str
    title: str
    line: int
    content: str
    embedding: list[float]


def search_passages(store: list[StoredPassage], org_id: str, query_vec: list[float],
                    threshold: float = POLICY_THRESHOLD, limit: int = POLICY_LIMIT) -> dict:
    mine = [p for p in store if p.org_id == org_id]            # WHERE org_id = $1
    scored = sorted(((cosine_similarity(query_vec, p.embedding), p) for p in mine),
                    key=lambda t: t[0], reverse=True)[:limit]  # ORDER BY embedding <=> query LIMIT n
    kept = [{"document": p.document_id, "title": p.title, "line": p.line, "text": p.content,
             "similarity": round(s, 3)} for s, p in scored if s >= threshold]
    return {"abstained": not kept, "passages": kept}          # below-threshold text is never returned
