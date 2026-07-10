"""
pipeline/dedup_detections.py

Merges near-duplicate damage_items from the VLM's Terminate call. Known issue
(CLAUDE.md #3): the VLM has no memory of its own prior claims within one
Terminate call and routinely emits multiple entries for what is really the
SAME physical damage — same part, heavily overlapping bbox, sometimes even a
slightly different damage_type label each time (e.g. "dent" then "scuff" on
the same door corner). Left unmerged this inflates cost (each entry gets its
own repair line) and, since the crop-tile UI shows one big tile per entry,
makes duplicates impossible to miss.

Pure function, no VLM calls, no DB access — operates on the plain dicts already
present in vlm_damage_items (bbox_pct: [x1,y1,x2,y2] in 0-100 percent space).
"""

from __future__ import annotations

from typing import Dict, List, Tuple

_SEVERITY_RANK = {"minor": 1, "moderate": 2, "severe": 3}
_RANK_SEVERITY = {1: "minor", 2: "moderate", 3: "severe"}

DEFAULT_IOU_THRESHOLD = 0.5


def _iou(a: List[float], b: List[float]) -> float:
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    area_a = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1)
    area_b = max(0.0, bx2 - bx1) * max(0.0, by2 - by1)
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def _union_bbox(a: List[float], b: List[float]) -> List[float]:
    return [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]


def dedupe_damage_items(
    items: List[dict],
    iou_threshold: float = DEFAULT_IOU_THRESHOLD,
) -> Tuple[List[dict], List[str]]:
    """
    Merge Terminate items that are almost certainly the same physical damage:
    same `part`, and bbox_pct overlapping at IoU >= iou_threshold.

    Each merged cluster becomes ONE item:
      - severity   = the highest severity among the merged items
      - confidence = the highest confidence among the merged items
      - damage_type = the damage_type of whichever merged item had that highest
                       confidence (the VLM's own best read, not a blended guess)
      - bbox_pct   = the UNION of all merged boxes (never shrinks coverage)

    Returns (deduped_items, warnings) — warnings are informational, not
    escalation triggers (this is expected VLM noise, not an intake problem).
    """
    # Group by part first — never merge across different physical parts.
    by_part: Dict[str, List[int]] = {}
    for i, it in enumerate(items):
        by_part.setdefault(str(it.get("part", "")), []).append(i)

    merged_flags = [False] * len(items)
    clusters: List[List[int]] = []

    for part, idxs in by_part.items():
        # Greedy clustering: each new item joins the first existing cluster
        # (in this part) it overlaps enough with, else starts a new one.
        part_clusters: List[Dict] = []  # [{"bbox": [...], "members": [idx, ...]}]
        for i in idxs:
            bbox = items[i].get("bbox_pct") or [0, 0, 0, 0]
            joined = False
            for cluster in part_clusters:
                if _iou(bbox, cluster["bbox"]) >= iou_threshold:
                    cluster["bbox"] = _union_bbox(cluster["bbox"], bbox)
                    cluster["members"].append(i)
                    joined = True
                    break
            if not joined:
                part_clusters.append({"bbox": list(bbox), "members": [i]})
        clusters.extend(c["members"] for c in part_clusters)

    deduped: List[dict] = []
    warnings: List[str] = []
    for members in clusters:
        if len(members) == 1:
            deduped.append(items[members[0]])
            continue

        merged_items = [items[i] for i in members]
        best = max(merged_items, key=lambda it: float(it.get("confidence", 0.0) or 0.0))
        top_rank = max(
            _SEVERITY_RANK.get(str(it.get("severity", "minor")).lower(), 1)
            for it in merged_items
        )
        union_bbox = merged_items[0].get("bbox_pct") or [0, 0, 0, 0]
        for it in merged_items[1:]:
            union_bbox = _union_bbox(union_bbox, it.get("bbox_pct") or union_bbox)

        merged = dict(best)
        merged["severity"] = _RANK_SEVERITY[top_rank]
        merged["bbox_pct"] = union_bbox
        deduped.append(merged)

        distinct_types = sorted({str(it.get("damage_type", "")) for it in merged_items})
        part = str(best.get("part", "unknown"))
        warnings.append(
            f"DEDUP: merged {len(members)} overlapping '{part}' detections "
            f"({', '.join(distinct_types)}) into one — kept the highest-confidence "
            f"read ('{best.get('damage_type', '')}', {round(float(best.get('confidence', 0.0) or 0.0) * 100)}%)."
        )

    return deduped, warnings
