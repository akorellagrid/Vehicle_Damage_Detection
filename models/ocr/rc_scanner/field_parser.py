import re
from dataclasses import dataclass


@dataclass
class OCRLine:
    text: str
    confidence: float
    bbox: list | None = None


@dataclass
class FieldResult:
    value: str
    confidence: float
    status: str
    source_text: str


# Thresholds reduced because real RC images have variable print/scan quality
# and EasyOCR confidence on noisy/degraded documents is inherently lower.
DEFAULT_THRESHOLDS = {
    "critical": {"accept": 0.50, "review": 0.35},
    "important": {"accept": 0.45, "review": 0.30},
    "optional": {"accept": 0.40, "review": 0.25},
}


FIELD_IMPORTANCE = {
    "registrationNumber": "critical",
    "chassisNumber": "critical",
    "engineNumber": "critical",
    "owner": "important",
    "father": "important",
    "registered": "important",
    "makerDescription": "important",
    "makerModel": "important",
    "fuelType": "important",
    "category": "important",
    "categoryDescription": "optional",
    "bodyType": "optional",
    "colorType": "optional",
    "normsType": "optional",
    "manufactured": "optional",
    "rto": "important",
    "cubicCapacity": "optional",
    "grossWeight": "optional",
    "wheelBase": "optional",
    "unladenWeight": "optional",
    "cylinders": "optional",
    "seatingCapacity": "optional",
    "sleepingCapacity": "optional",
    "standingCapacity": "optional",
    "ownerNumber": "optional",
    "currentAddress": "optional",
    "permanentAddress": "optional",
    "fitnessUpto": "optional",
}


def clean_text(text: str) -> str:
    text = text.upper().strip()
    text = text.replace("|", "I")
    text = re.sub(r"[^A-Z0-9:/,\-&().\s]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def normalize_value(text: str) -> str:
    text = text.upper().strip()
    text = re.sub(r"[^A-Z0-9]", "", text)
    return text


def normalize_spaces(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def clamp_score(score: float) -> float:
    return max(0.0, min(1.0, score))


def classify_status(field_name: str, score: float, has_value: bool) -> str:
    if not has_value:
        return "missing"

    band = FIELD_IMPORTANCE.get(field_name, "optional")
    thresholds = DEFAULT_THRESHOLDS[band]

    if score >= thresholds["accept"]:
        return "accepted"
    if score >= thresholds["review"]:
        return "fallback_used"
    return "low_confidence"


def make_result(field_name: str, value: str, score: float, source_text: str) -> FieldResult:
    value = normalize_spaces(value)
    score = clamp_score(score)
    status = classify_status(field_name, score, bool(value))

    if status == "low_confidence":
        return FieldResult(value="", confidence=score, status=status, source_text=source_text)

    return FieldResult(value=value, confidence=score, status=status, source_text=source_text)


def empty_result() -> FieldResult:
    return FieldResult(value="", confidence=0.0, status="missing", source_text="")


def score_line(line: OCRLine, label_bonus: float = 0.0, pattern_bonus: float = 0.0, penalty: float = 0.0) -> float:
    return clamp_score(line.confidence * 0.7 + label_bonus + pattern_bonus - penalty)


def best_result(field_name: str, candidates: list[FieldResult]) -> FieldResult:
    if not candidates:
        return empty_result()
    return sorted(candidates, key=lambda x: x.confidence, reverse=True)[0]


def _fuzzy_contains(text: str, keyword: str, max_errors: int = 2) -> bool:
    """Return True if *keyword* appears anywhere in *text* with ≤max_errors
    substitution/insertion/deletion errors (simple sliding-window edit distance).
    Used so that OCR noise like 'Regm;' still matches 'REGN'.
    """
    kw = keyword.upper()
    txt = text.upper()
    klen = len(kw)
    if klen == 0:
        return True
    if klen > len(txt):
        # Allow matching a prefix of the keyword in very short lines
        kw = kw[:len(txt)]
        klen = len(kw)
    for i in range(len(txt) - klen + 1):
        window = txt[i:i + klen]
        errors = sum(a != b for a, b in zip(kw, window))
        if errors <= max_errors:
            return True
    return False


def extract_value_after_label(line: str, labels: list[str]) -> str:
    line_u = clean_text(line)
    has_sep = bool(re.search(r"[:\-;]", line_u))

    for label in labels:
        # ── Exact regex match ────────────────────────────────────────────────
        pattern = rf"^(?:{label})\s*[:\-;.]?\s*(.+)$"
        m = re.match(pattern, line_u)
        if m:
            value = normalize_spaces(m.group(1))
            if value and value != label:
                # If no separator present, reject values that look like bare
                # label words (e.g. "NAME" from "OWNER NAME")
                if not has_sep and len(value) <= 7 and value.isalpha():
                    pass  # fall through to next label
                else:
                    return value

        # ── Fuzzy match (only when a separator character is present) ─────────
        if not has_sep:
            continue

        plain_kw = re.sub(r"[.?*+\[\]()|^$\\]", "", label).strip()
        if plain_kw and _fuzzy_contains(line_u, plain_kw, max_errors=2):
            m2 = re.search(
                rf"{re.escape(plain_kw[:max(3, len(plain_kw)-2)])}[^:\-;]*[:\-;.]?\s*(.+)",
                line_u, re.IGNORECASE,
            )
            if m2:
                value = normalize_spaces(m2.group(1))
                # Reject values that are clearly just label words
                if value and len(value) >= 2 and not (
                    len(value) <= 6 and value.isalpha() and value.isupper()
                ):
                    return value

    return ""


def is_label_only_line(line: str, labels: list[str]) -> bool:
    line_u = clean_text(line)
    for label in labels:
        if re.fullmatch(rf"(?:{label})\s*[:\-]?", line_u):
            return True
    return False


def _normalize_reg_no(raw: str) -> str:
    """Position-aware normalisation of an Indian registration number.

    Indian plate format: SS DD [L|LL|LLL] NNNN
      SS = 2-letter state code      → never modify
      DD = 2-digit district         → I→1, O/Q→0
      L* = 1-3 letter series        → never modify
      NNNN = 4-digit ending number  → I→1, O/Q→0, B→8, Z→2
    """
    t = raw.upper().replace(" ", "")
    n = len(t)
    if n < 6:
        return t

    result = list(t)
    last4_start = n - 4

    # Digit lookalike maps (safe only in digit positions)
    digit_map_district = {"I": "1", "O": "0", "Q": "0"}               # positions 2-3
    digit_map_number   = {"I": "1", "O": "0", "Q": "0", "B": "8", "Z": "2"}  # last 4

    # District positions (2 and 3)
    for i in (2, 3):
        if i < n and result[i] in digit_map_district:
            result[i] = digit_map_district[result[i]]

    # Last 4 number positions
    for i in range(last4_start, n):
        if result[i] in digit_map_number:
            result[i] = digit_map_number[result[i]]

    return "".join(result)



def find_registration_number(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    # Broad pattern — allows OCR noise characters between groups
    broad_pattern = r"\b[A-Z]{2}\s*[A-Z0-9]{1,2}\s*[A-Z0-9]{1,3}\s*[A-Z0-9]{4}\b"
    strict_pattern = r"^[A-Z]{2}[0-9]{1,2}[A-Z]{1,3}[0-9]{4}$"
    label_keywords = ["REGN", "REGD", "REGISTRATION", "REGM", "VEHICLE NO", "VEH NO"]

    for line in lines:
        text = clean_text(line.text)
        for match in re.finditer(broad_pattern, text):
            raw = normalize_value(match.group(0))
            value = _normalize_reg_no(raw)
            # Must match strict Indian plate format after normalisation
            if not re.fullmatch(strict_pattern, value):
                continue
            has_label = any(_fuzzy_contains(text, kw, 1) for kw in label_keywords)
            label_bonus = 0.20 if has_label else 0.0
            pattern_bonus = 0.30  # passed strict check
            score = score_line(line, label_bonus, pattern_bonus)
            candidates.append(make_result("registrationNumber", value, score, line.text))

    return best_result("registrationNumber", candidates)





def find_registered_date(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"REGISTERED", r"DATE OF REGN", r"DATE OF REGISTRATION", r"REGN DATE"]
    pattern = r"\b([0-3]?\d[/\-][0-1]?\d[/\-][12]\d{3}|[12]\d{3}[/\-][0-1]?\d[/\-][0-3]?\d)\b"

    for i, line in enumerate(lines):
        text = clean_text(line.text)

        for match in re.finditer(pattern, text):
            label_bonus = 0.15 if any(re.search(rf"\b{label}\b", text) for label in labels) else 0.0
            score = score_line(line, label_bonus, 0.15)
            candidates.append(make_result("registered", match.group(1), score, line.text))

        if is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            next_text = clean_text(nxt.text)
            m = re.search(pattern, next_text)
            if m:
                score = score_line(nxt, 0.12, 0.15)
                candidates.append(make_result("registered", m.group(1), score, nxt.text))

    return best_result("registered", candidates)


def find_owner_name(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"OWNER NAME", r"REGISTERED OWNER", r"OWNER", r"OWNER NOME", r"OWNERNAME"]
    label_keywords = ["OWNER", "REGISTERED OWNER"]

    for i, line in enumerate(lines):
        text = clean_text(line.text)

        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.20, 0.05)
            candidates.append(make_result("owner", same_line, score, line.text))

        elif any(_fuzzy_contains(text, kw, 2) for kw in label_keywords):
            # Fuzzy: label in this line but value may be on next line
            if i + 1 < len(lines):
                nxt = lines[i + 1]
                next_text = clean_text(nxt.text)
                if next_text and len(next_text.split()) >= 1 and not any(
                    _fuzzy_contains(next_text, kw, 1) for kw in ["NUMBER", "CHASSIS", "ENGINE"]
                ):
                    score = score_line(nxt, 0.12, 0.05)
                    candidates.append(make_result("owner", next_text, score, nxt.text))

        if is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            next_text = clean_text(nxt.text)
            if next_text and len(next_text.split()) >= 1:
                score = score_line(nxt, 0.14, 0.05)
                candidates.append(make_result("owner", next_text, score, nxt.text))

    return best_result("owner", candidates)


def find_father_name(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"FATHER.?S NAME", r"FATHER NAME", r"SON/WIFE/DAUGHTER OF", r"S/O", r"D/O", r"W/O", r"FATHER"]

    for i, line in enumerate(lines):
        text = clean_text(line.text)

        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.20, 0.05)
            candidates.append(make_result("father", same_line, score, line.text))

        if is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            next_text = clean_text(nxt.text)
            if next_text:
                score = score_line(nxt, 0.12, 0.05)
                candidates.append(make_result("father", next_text, score, nxt.text))

    return best_result("father", candidates)


def find_current_address(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"CURRENT ADDRESS", r"PRESENT ADDRESS"]

    for i, line in enumerate(lines):
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.18, 0.03)
            candidates.append(make_result("currentAddress", same_line, score, line.text))
        elif is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            score = score_line(nxt, 0.10, 0.03)
            candidates.append(make_result("currentAddress", clean_text(nxt.text), score, nxt.text))

    return best_result("currentAddress", candidates)


def find_permanent_address(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"PERMANENT ADDRESS", r"ADDRESS"]

    for i, line in enumerate(lines):
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.18, 0.03)
            candidates.append(make_result("permanentAddress", same_line, score, line.text))
        elif is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            score = score_line(nxt, 0.10, 0.03)
            candidates.append(make_result("permanentAddress", clean_text(nxt.text), score, nxt.text))

    return best_result("permanentAddress", candidates)


def find_owner_number(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"OWNER NUMBER", r"NO OF OWNERS", r"OWNERSHIP SERIAL"]

    for line in lines:
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)

        for candidate_text in [same_line, text]:
            m = re.search(r"\b\d+\b", candidate_text)
            if m:
                label_bonus = 0.18 if same_line else 0.10
                score = score_line(line, label_bonus, 0.08)
                candidates.append(make_result("ownerNumber", m.group(0), score, line.text))

    return best_result("ownerNumber", candidates)


def find_category(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"CATEGORY", r"CLASS OF VEHICLE", r"VEHICLE CLASS"]
    known = ["2WN", "LMV", "MCWG", "MCWOG", "HMV", "LGV"]

    for line in lines:
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)

        for candidate_text in [same_line, text]:
            for token in known:
                if token and token in candidate_text:
                    label_bonus = 0.18 if same_line else 0.08
                    score = score_line(line, label_bonus, 0.15)
                    candidates.append(make_result("category", token, score, line.text))

    return best_result("category", candidates)


def find_category_description(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"CATEGORY DESCRIPTION", r"CLASS OF VEHICLE", r"VEHICLE CLASS DESCRIPTION"]

    for i, line in enumerate(lines):
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.18, 0.05)
            candidates.append(make_result("categoryDescription", same_line, score, line.text))
        elif is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            score = score_line(nxt, 0.10, 0.05)
            candidates.append(make_result("categoryDescription", clean_text(nxt.text), score, nxt.text))

    return best_result("categoryDescription", candidates)


def find_chassis_number(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    chassis_labels = [r"CHASSIS NO", r"CHASSIS NUMBER", r"CHS NO", r"VIN",
                      r"CHASSIS NUINBER", r"CHAS NO", r"CHASIS NO"]
    chassis_keywords = ["CHASSIS", "CHAS", "CHS", "VIN"]

    for line in lines:
        text = clean_text(line.text)
        has_label = any(_fuzzy_contains(text, kw, 2) for kw in chassis_keywords)

        labeled = extract_value_after_label(text, chassis_labels)
        if labeled:
            cleaned = normalize_value(labeled)
            m = re.search(r"\b[A-HJ-NPR-Z0-9]{10,25}\b", cleaned)
            if m:
                score = score_line(line, 0.25, 0.25)
                candidates.append(make_result("chassisNumber", m.group(0), score, line.text))

        # Scan all tokens on chassis-labelled lines OR any 17-char VIN-like token
        for match in re.finditer(r"\b[A-HJ-NPR-Z0-9]{10,25}\b", text):
            value = match.group(0)
            penalty = 0.05 if len(value) != 17 else 0.0
            label_bonus = 0.15 if has_label else 0.0
            score = score_line(line, label_bonus, 0.20, penalty)
            candidates.append(make_result("chassisNumber", value, score, line.text))

    return best_result("chassisNumber", candidates)


def find_engine_number(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    engine_labels = [r"ENGINE NO", r"ENGINE NUMBER", r"ENG NO", r"ENGINE/MOTOR NO",
                     r"MOTOR NO", r"MOTOR NUMBER", r"ENG NUMBER", r"ENGINE SERIAL"]
    engine_keywords = ["ENGINE", "MOTOR", "ENG"]
    skip_tokens = {"ENGINE", "NUMBER", "MOTOR", "SERIAL", "NUMBER"}

    for i, line in enumerate(lines):
        text = clean_text(line.text)
        has_label = any(_fuzzy_contains(text, kw, 1) for kw in engine_keywords)

        labeled = extract_value_after_label(text, engine_labels)
        if labeled:
            cleaned = normalize_value(labeled)
            m = re.search(r"\b[A-Z0-9]{5,25}\b", cleaned)
            if m:
                score = score_line(line, 0.25, 0.15)
                candidates.append(make_result("engineNumber", m.group(0), score, line.text))

        if has_label:
            tokens = re.findall(r"\b[A-Z0-9]{5,25}\b", text)
            for token in tokens:
                if token not in skip_tokens:
                    score = score_line(line, 0.12, 0.10)
                    candidates.append(make_result("engineNumber", token, score, line.text))
            # Value might be on next line
            if i + 1 < len(lines):
                nxt = lines[i + 1]
                nxt_text = clean_text(nxt.text)
                tokens2 = re.findall(r"\b[A-Z0-9]{5,25}\b", nxt_text)
                for token in tokens2:
                    if token not in skip_tokens:
                        score = score_line(nxt, 0.10, 0.08)
                        candidates.append(make_result("engineNumber", token, score, nxt.text))

    return best_result("engineNumber", candidates)


def find_maker_description(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"MAKER DESCRIPTION", r"MAKER.?S NAME", r"MAKER NAME",
              r"MANUFACTURER", r"MAKE", r"MAKER", r"VEHICLE MAKE"]
    maker_keywords = ["MAKER", "MAKE", "MANUFACTURER", "MFR"]
    # Known Indian vehicle makers for bonus scoring
    known_makers = [
        "HERO", "HONDA", "BAJAJ", "YAMAHA", "SUZUKI", "TVS", "MARUTI",
        "HYUNDAI", "TATA", "MAHINDRA", "KIA", "FORD", "TOYOTA", "ROYAL ENFIELD",
        "PULSAR", "SPLENDOR", "ACTIVA", "SWIFT", "ALTO", "WAGON"
    ]

    for i, line in enumerate(lines):
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.22, 0.05)
            candidates.append(make_result("makerDescription", same_line, score, line.text))

        elif any(_fuzzy_contains(text, kw, 1) for kw in maker_keywords):
            if i + 1 < len(lines):
                nxt = lines[i + 1]
                score = score_line(nxt, 0.12, 0.05)
                candidates.append(make_result("makerDescription", clean_text(nxt.text), score, nxt.text))

        elif is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            score = score_line(nxt, 0.12, 0.05)
            candidates.append(make_result("makerDescription", clean_text(nxt.text), score, nxt.text))

        # Bonus: line contains a known maker name
        for maker in known_makers:
            if maker in text:
                score = score_line(line, 0.10, 0.15)
                candidates.append(make_result("makerDescription", maker, score, line.text))

    return best_result("makerDescription", candidates)


def find_maker_model(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"MAKER MODEL", r"MODEL NAME", r"MODEL"]

    for i, line in enumerate(lines):
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.20, 0.05)
            candidates.append(make_result("makerModel", same_line, score, line.text))
        elif is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            next_text = clean_text(nxt.text)
            if next_text:
                score = score_line(nxt, 0.12, 0.05)
                candidates.append(make_result("makerModel", next_text, score, nxt.text))

    return best_result("makerModel", candidates)


def find_maker_variant(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"VARIANT", r"MODEL VARIANT"]

    for i, line in enumerate(lines):
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.18, 0.04)
            candidates.append(make_result("makerVariant", same_line, score, line.text))
        elif is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            score = score_line(nxt, 0.10, 0.04)
            candidates.append(make_result("makerVariant", clean_text(nxt.text), score, nxt.text))

    return best_result("makerVariant", candidates)


def find_body_type(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"BODY TYPE"]

    for line in lines:
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.18, 0.05)
            candidates.append(make_result("bodyType", same_line, score, line.text))

    return best_result("bodyType", candidates)


def find_fuel_type(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    fuels = ["PETROL", "DIESEL", "ELECTRIC", "CNG", "LPG", "HYBRID", "EV"]
    # OCR variants (prefix of at least 4 chars is reliable)
    fuel_variants = {
        "PETROL": ["PETROL", "PETR"],
        "DIESEL": ["DIESEL", "DIEL"],
        "ELECTRIC": ["ELECTRIC", "ELECT", "EV"],
        "CNG": ["CNG"],
        "LPG": ["LPG"],
        "HYBRID": ["HYBRID", "HYBR"],
    }

    for line in lines:
        text = clean_text(line.text)
        for fuel, variants in fuel_variants.items():
            if any(v in text for v in variants):
                label_bonus = 0.18 if _fuzzy_contains(text, "FUEL", 1) else 0.0
                score = score_line(line, label_bonus, 0.15)
                candidates.append(make_result("fuelType", fuel, score, line.text))

    return best_result("fuelType", candidates)


def find_color_type(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"COLOUR", r"COLOR", r"COLOR TYPE"]

    for line in lines:
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.18, 0.05)
            candidates.append(make_result("colorType", same_line, score, line.text))

    return best_result("colorType", candidates)


def find_norms_type(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"EMISSION NORMS", r"NORMS TYPE", r"NORMS"]

    for line in lines:
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.18, 0.05)
            candidates.append(make_result("normsType", same_line, score, line.text))

    return best_result("normsType", candidates)


def find_fitness_upto(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"FITNESS UPTO", r"FITNESS VALIDITY"]
    pattern = r"\b([0-3]?\d[/\-][0-1]?\d[/\-][12]\d{3}|[12]\d{3}[/\-][0-1]?\d[/\-][0-3]?\d)\b"

    for line in lines:
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            m = re.search(pattern, same_line)
            if m:
                score = score_line(line, 0.18, 0.15)
                candidates.append(make_result("fitnessUpto", m.group(1), score, line.text))

    return best_result("fitnessUpto", candidates)


def find_manufactured(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"MANUFACTURED", r"MONTH.YEAR OF MFG", r"MONTH YEAR OF MFG", r"MFG", r"YEAR OF MFG"]

    for line in lines:
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            m = re.search(r"\b([0-1]?\d[/\-][12]\d{3}|[12]\d{3})\b", same_line)
            if m:
                score = score_line(line, 0.18, 0.12)
                candidates.append(make_result("manufactured", m.group(1), score, line.text))

    return best_result("manufactured", candidates)


def find_rto(lines: list[OCRLine]) -> FieldResult:
    candidates = []
    labels = [r"RTO", r"REGISTERING AUTHORITY", r"REGISTRATION AUTHORITY"]

    for i, line in enumerate(lines):
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)
        if same_line:
            score = score_line(line, 0.20, 0.05)
            candidates.append(make_result("rto", same_line, score, line.text))
        elif is_label_only_line(text, labels) and i + 1 < len(lines):
            nxt = lines[i + 1]
            score = score_line(nxt, 0.10, 0.05)
            candidates.append(make_result("rto", clean_text(nxt.text), score, nxt.text))

    return best_result("rto", candidates)


def find_numeric_field(lines: list[OCRLine], field_name: str, labels: list[str]) -> FieldResult:
    candidates = []

    for line in lines:
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)

        for candidate_text in [same_line, text]:
            m = re.search(r"\b\d+(?:\.\d+)?\b", candidate_text)
            if m:
                label_bonus = 0.18 if same_line else 0.08
                score = score_line(line, label_bonus, 0.10)
                candidates.append(make_result(field_name, m.group(0), score, line.text))

    return best_result(field_name, candidates)


def find_integer_field(lines: list[OCRLine], field_name: str, labels: list[str]) -> FieldResult:
    candidates = []

    for line in lines:
        text = clean_text(line.text)
        same_line = extract_value_after_label(text, labels)

        for candidate_text in [same_line, text]:
            m = re.search(r"\b\d+\b", candidate_text)
            if m:
                label_bonus = 0.18 if same_line else 0.08
                score = score_line(line, label_bonus, 0.10)
                candidates.append(make_result(field_name, m.group(0), score, line.text))

    return best_result(field_name, candidates)


def find_cubic_capacity(lines: list[OCRLine]) -> FieldResult:
    return find_numeric_field(lines, "cubicCapacity", [r"CUBIC CAPACITY", r"CUBIC CAP", r"CC"])


def find_gross_weight(lines: list[OCRLine]) -> FieldResult:
    return find_numeric_field(lines, "grossWeight", [r"GROSS WEIGHT", r"GVW"])


def find_wheel_base(lines: list[OCRLine]) -> FieldResult:
    return find_numeric_field(lines, "wheelBase", [r"WHEEL BASE", r"WHEELBASE"])


def find_unladen_weight(lines: list[OCRLine]) -> FieldResult:
    return find_numeric_field(lines, "unladenWeight", [r"UNLADEN WEIGHT"])


def find_cylinders(lines: list[OCRLine]) -> FieldResult:
    return find_integer_field(lines, "cylinders", [r"NO OF CYLINDERS", r"CYLINDERS"])


def find_seating_capacity(lines: list[OCRLine]) -> FieldResult:
    return find_integer_field(lines, "seatingCapacity", [r"SEATING CAPACITY", r"SEATING"])


def find_sleeping_capacity(lines: list[OCRLine]) -> FieldResult:
    return find_integer_field(lines, "sleepingCapacity", [r"SLEEPING CAPACITY"])


def find_standing_capacity(lines: list[OCRLine]) -> FieldResult:
    return find_integer_field(lines, "standingCapacity", [r"STANDING CAPACITY"])