import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { formatDateDisplay, formatDateTimeMinute } from "@/lib/date-utils";
import { ReceiptPaper } from "./asset-handovers";

const receipt = {
  id: "receipt-1",
  handoverNumber: "HO-2026-0042",
  type: "Return / Offboarding" as const,
  employeeId: "employee-1",
  employeeNumber: "EMP-0042",
  employeeName: "Alex Morgan",
  employeeEmail: "alex@example.test",
  assetId: "asset-1",
  assetName: "Business laptop",
  assetTag: "AST-0042",
  assetType: "Laptop",
  serialNumber: "SER-0042",
  assignmentId: "assignment-1",
  handoverDate: "2026-11-30",
  condition: "Excellent" as const,
  includedAccessories: ["Charger", "Dock"],
  notes: "Returned with both accessories.",
  acknowledged: true,
  acknowledgedAt: "2026-11-30T09:30:00.000Z",
  signatureData: JSON.stringify({ userId: "employee-user" }),
  createdAt: "2026-11-30T09:30:00.000Z",
  issuedByName: "IT Agent",
  assignmentReturnedDate: "2026-11-30",
};

describe("printable asset handover receipt", () => {
  it("renders the complete custody and acknowledgement details", () => {
    render(<ReceiptPaper receipt={receipt} />);

    for (const value of [
      "HO-2026-0042",
      "Return / Offboarding",
      formatDateDisplay(receipt.handoverDate),
      "Business laptop",
      "AST-0042",
      "SER-0042",
      "Alex Morgan",
      "EMP-0042",
      "alex@example.test",
      "Charger, Dock",
      "Returned with both accessories.",
      "Acknowledged by Alex Morgan",
      formatDateTimeMinute(receipt.acknowledgedAt),
      "IT Agent",
    ]) {
      expect(screen.getAllByText(value).length).toBeGreaterThan(0);
    }
  });

  it("limits print output to the receipt on a clean white page", () => {
    const source = readFileSync("client/src/pages/asset-handovers.tsx", "utf8");
    expect(source).toContain("@page { size: auto; margin: 10mm; }");
    expect(source).toContain(".receipt-print, .receipt-print * { visibility: visible !important; }");
    expect(source).toContain("Print / save PDF</Button>");
    expect(source).toContain("disabled={!detailQuery.data || detailQuery.isLoading || detailQuery.isError}");
  });
});
