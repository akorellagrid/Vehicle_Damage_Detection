"""
Output schema for the RC Scanner pipeline.
Defines the structured result returned by RCPipeline.process_image().
"""

from dataclasses import dataclass, field
from typing import Optional


@dataclass
class RCOutput:
    """Structured output from the RC scanner pipeline."""

    # ── Core identifiers ──────────────────────────────────────────────────────
    valid: bool = False
    registrationNumber: str = ""
    chassisNumber: str = ""
    engineNumber: str = ""

    # ── Owner info ────────────────────────────────────────────────────────────
    owner: str = ""
    father: str = ""
    ownerNumber: str = ""
    mobile: str = ""
    currentAddress: str = ""
    permanentAddress: str = ""
    masked: bool = False

    # ── Vehicle details ───────────────────────────────────────────────────────
    makerDescription: str = ""
    makerModel: str = ""
    makerVariant: str = ""
    bodyType: str = ""
    fuelType: str = ""
    colorType: str = ""
    normsType: str = ""
    category: str = ""
    categoryDescription: str = ""

    # ── Dates ─────────────────────────────────────────────────────────────────
    registered: str = ""
    manufactured: str = ""
    fitnessUpto: str = ""

    # ── Administrative ────────────────────────────────────────────────────────
    rto: str = ""
    status: str = ""
    financed: bool = False
    lender: str = ""
    commercial: bool = False
    blacklistStatus: str = ""
    nocDetails: str = ""

    # ── Insurance ─────────────────────────────────────────────────────────────
    insuranceProvider: str = ""
    insurancePolicyNumber: str = ""
    insuranceUpto: str = ""

    # ── Technical specs ───────────────────────────────────────────────────────
    cubicCapacity: str = ""
    grossWeight: str = ""
    wheelBase: str = ""
    unladenWeight: str = ""
    cylinders: str = ""
    seatingCapacity: str = ""
    sleepingCapacity: str = ""
    standingCapacity: str = ""

    # ── Permit / tax / pollution ──────────────────────────────────────────────
    pollutionCertificateNumber: str = ""
    pollutionCertificateUpto: str = ""
    permitNumber: str = ""
    permitIssued: str = ""
    permitFrom: str = ""
    permitUpto: str = ""
    permitType: str = ""
    taxUpto: str = ""
    taxPaidUpto: str = ""
    nationalPermitNumber: str = ""
    nationalPermitIssued: str = ""
    nationalPermitFrom: str = ""
    nationalPermitUpto: str = ""
    nationalPermitIssuedBy: str = ""

    # ── Optional extras ───────────────────────────────────────────────────────
    challanDetails: Optional[object] = None
    exShowroomPrice: Optional[float] = None
    nonUseStatus: Optional[bool] = None
    nonUseFrom: Optional[str] = None
    nonUseTo: Optional[str] = None
    blacklistDetails: list = field(default_factory=list)

    # ── Confidence / diagnostics ──────────────────────────────────────────────
    ocr_confidence: float = 0.0
    field_confidence: dict = field(default_factory=dict)
    field_status: dict = field(default_factory=dict)
    field_source_text: dict = field(default_factory=dict)
    raw_text: str = ""
    cleaned_text: str = ""

    def to_dict(self) -> dict:
        """Serialise to a plain dict (mirrors the dict returned by rc_parser)."""
        return {k: v for k, v in self.__dict__.items()}


def rc_output_from_pipeline(result: dict) -> RCOutput:
    """
    Convert the dict returned by RCPipeline.process_image() into an RCOutput.

    Args:
        result: The dict produced by RCPipeline.process_image()

    Returns:
        RCOutput instance
    """
    fields = result.get("fields", {})
    return RCOutput(
        valid=fields.get("valid", False),
        registrationNumber=fields.get("registrationNumber", ""),
        chassisNumber=fields.get("chassisNumber", ""),
        engineNumber=fields.get("engineNumber", ""),
        owner=fields.get("owner", ""),
        father=fields.get("father", ""),
        ownerNumber=fields.get("ownerNumber", ""),
        mobile=fields.get("mobile", ""),
        currentAddress=fields.get("currentAddress", ""),
        permanentAddress=fields.get("permanentAddress", ""),
        masked=fields.get("masked", False),
        makerDescription=fields.get("makerDescription", ""),
        makerModel=fields.get("makerModel", ""),
        makerVariant=fields.get("makerVariant", ""),
        bodyType=fields.get("bodyType", ""),
        fuelType=fields.get("fuelType", ""),
        colorType=fields.get("colorType", ""),
        normsType=fields.get("normsType", ""),
        category=fields.get("category", ""),
        categoryDescription=fields.get("categoryDescription", ""),
        registered=fields.get("registered", ""),
        manufactured=fields.get("manufactured", ""),
        fitnessUpto=fields.get("fitnessUpto", ""),
        rto=fields.get("rto", ""),
        status=fields.get("status", ""),
        financed=fields.get("financed", False),
        lender=fields.get("lender", ""),
        commercial=fields.get("commercial", False),
        blacklistStatus=fields.get("blacklistStatus", ""),
        nocDetails=fields.get("nocDetails", ""),
        insuranceProvider=fields.get("insuranceProvider", ""),
        insurancePolicyNumber=fields.get("insurancePolicyNumber", ""),
        insuranceUpto=fields.get("insuranceUpto", ""),
        cubicCapacity=fields.get("cubicCapacity", ""),
        grossWeight=fields.get("grossWeight", ""),
        wheelBase=fields.get("wheelBase", ""),
        unladenWeight=fields.get("unladenWeight", ""),
        cylinders=fields.get("cylinders", ""),
        seatingCapacity=fields.get("seatingCapacity", ""),
        sleepingCapacity=fields.get("sleepingCapacity", ""),
        standingCapacity=fields.get("standingCapacity", ""),
        pollutionCertificateNumber=fields.get("pollutionCertificateNumber", ""),
        pollutionCertificateUpto=fields.get("pollutionCertificateUpto", ""),
        permitNumber=fields.get("permitNumber", ""),
        permitIssued=fields.get("permitIssued", ""),
        permitFrom=fields.get("permitFrom", ""),
        permitUpto=fields.get("permitUpto", ""),
        permitType=fields.get("permitType", ""),
        taxUpto=fields.get("taxUpto", ""),
        taxPaidUpto=fields.get("taxPaidUpto", ""),
        nationalPermitNumber=fields.get("nationalPermitNumber", ""),
        nationalPermitIssued=fields.get("nationalPermitIssued", ""),
        nationalPermitFrom=fields.get("nationalPermitFrom", ""),
        nationalPermitUpto=fields.get("nationalPermitUpto", ""),
        nationalPermitIssuedBy=fields.get("nationalPermitIssuedBy", ""),
        challanDetails=fields.get("challanDetails"),
        exShowroomPrice=fields.get("exShowroomPrice"),
        nonUseStatus=fields.get("nonUseStatus"),
        nonUseFrom=fields.get("nonUseFrom"),
        nonUseTo=fields.get("nonUseTo"),
        blacklistDetails=fields.get("blacklistDetails", []),
        ocr_confidence=result.get("ocr_confidence", 0.0),
        field_confidence=fields.get("field_confidence", {}),
        field_status=fields.get("field_status", {}),
        field_source_text=fields.get("field_source_text", {}),
        raw_text=fields.get("raw_text", ""),
        cleaned_text=fields.get("cleaned_text", ""),
    )
