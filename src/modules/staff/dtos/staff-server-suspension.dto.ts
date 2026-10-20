export interface StaffServerSuspensionRow {
  id: string;
  reason: string;
  suspendedBy: string;
  suspendedAt: Date;
  reactivatedBy: string | null;
  reactivatedAt: Date | null;
}

export interface StaffServerSuspensionResponseDto {
  id: string;
  reason: string;
  suspendedBy: string;
  suspendedAt: string;
  reactivatedBy: string | null;
  reactivatedAt: string | null;
}

export interface ListStaffServerSuspensionsResponseDto {
  data: StaffServerSuspensionResponseDto[];
}

export const STAFF_SERVER_SUSPENSION_SELECT = {
  id: true,
  reason: true,
  suspendedBy: true,
  suspendedAt: true,
  reactivatedBy: true,
  reactivatedAt: true,
} as const;

export const toStaffServerSuspensionResponse = (
  row: StaffServerSuspensionRow,
): StaffServerSuspensionResponseDto => ({
  id: row.id,
  reason: row.reason,
  suspendedBy: row.suspendedBy,
  suspendedAt: row.suspendedAt.toISOString(),
  reactivatedBy: row.reactivatedBy,
  reactivatedAt: row.reactivatedAt?.toISOString() ?? null,
});
