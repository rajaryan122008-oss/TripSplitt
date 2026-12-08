import { jsPDF } from 'jspdf';
import {
  CATEGORY_LABELS,
  getCurrencyDecimals,
  getCurrencyScale,
  type TripAnalytics,
} from './finance.ts';
import type {
  SettlementPaymentRecord,
  Trip,
  TripExpense,
  TripMember,
  TripStop,
} from './types.ts';

export interface TripPdfSummaryInput {
  trip: Trip;
  stops: TripStop[];
  members: TripMember[];
  expenses: TripExpense[];
  analytics: TripAnalytics;
  settlementRecords: SettlementPaymentRecord[];
}

function sanitizePdfText(value: string): string {
  return value
    .replace(/\u2014|\u2013/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatPdfMoney(minor: number, currency: string): string {
  const decimals = getCurrencyDecimals(currency);
  const scale = getCurrencyScale(currency);
  const sign = minor < 0 ? '-' : '';
  const absVal = Math.abs(minor) / scale;
  const formatted = absVal.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${sign}${currency} ${formatted}`;
}

export function downloadTripSummaryPdf({
  trip,
  stops,
  members,
  expenses,
  analytics,
  settlementRecords,
}: TripPdfSummaryInput): void {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 40;
  const contentWidth = pageWidth - margin * 2;
  const bottomLimit = pageHeight - 48;

  const palette = {
    canvas: [251, 248, 242] as const,
    subtle: [239, 233, 219] as const,
    border: [214, 206, 185] as const,
    inkPrimary: [27, 30, 29] as const,
    inkSecondary: [78, 84, 80] as const,
    accent: [15, 92, 102] as const,
    accentOnBg: [251, 248, 242] as const,
    sage: [30, 111, 78] as const,
    warning: [179, 92, 18] as const,
    danger: [184, 61, 40] as const,
  };

  let pageNumber = 1;
  let y = margin;

  const paintPageFrame = () => {
    doc.setFillColor(...palette.canvas);
    doc.rect(0, 0, pageWidth, pageHeight, 'F');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...palette.inkSecondary);
    doc.text(
      sanitizePdfText(`TripSplit Settlement Report / ${trip.joinCode}`),
      margin,
      pageHeight - 24
    );
    doc.text(`Page ${pageNumber}`, pageWidth - margin, pageHeight - 24, {
      align: 'right',
    });
  };

  const ensureSpace = (neededHeight: number) => {
    if (y + neededHeight <= bottomLimit) return;
    doc.addPage();
    pageNumber += 1;
    paintPageFrame();
    y = margin;
  };

  const drawSectionHeading = (title: string) => {
    ensureSpace(34);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(...palette.inkPrimary);
    doc.text(sanitizePdfText(title), margin, y);
    y += 6;
    doc.setDrawColor(...palette.border);
    doc.setLineWidth(1);
    doc.line(margin, y, pageWidth - margin, y);
    y += 14;
  };

  const isTransferPaid = (fromId: string, toId: string, amountMinor: number) =>
    settlementRecords.some(
      (r) =>
        r.fromMemberId === fromId &&
        r.toMemberId === toId &&
        r.amountMinor === amountMinor
    );

  // Page 1 setup
  paintPageFrame();

  // Top Header Band
  const routeText =
    stops.length > 0
      ? stops.map((s) => s.name).join(' -> ')
      : `${trip.origin} -> ${trip.destination}`;

  doc.setFillColor(...palette.accent);
  doc.rect(margin, y, contentWidth, 24, 'F');
  doc.setFont('courier', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...palette.accentOnBg);
  doc.text(
    sanitizePdfText(`TRIPSPLIT SUMMARY  |  CODE: ${trip.joinCode}`),
    margin + 10,
    y + 15.5
  );
  doc.text(
    trip.status === 'closed' ? 'STATUS: CLOSED' : 'STATUS: OPEN',
    pageWidth - margin - 10,
    y + 15.5,
    { align: 'right' }
  );
  y += 42;

  // Trip Title & Metadata
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(19);
  doc.setTextColor(...palette.inkPrimary);
  const titleLines = doc.splitTextToSize(sanitizePdfText(trip.name), contentWidth) as string[];
  doc.text(titleLines, margin, y);
  y += titleLines.length * 22;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(...palette.inkSecondary);
  const routeLines = doc.splitTextToSize(
    sanitizePdfText(`Route: ${routeText}`),
    contentWidth
  ) as string[];
  doc.text(routeLines, margin, y);
  y += routeLines.length * 14;

  doc.setFont('courier', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    sanitizePdfText(
      `Dates: ${trip.startDate} to ${trip.endDate}  |  Currency: ${trip.currency}  |  Members: ${members.length}`
    ),
    margin,
    y
  );
  y += 20;

  // 4 KPI Boxes
  const kpiGap = 8;
  const kpiWidth = (contentWidth - kpiGap * 3) / 4;
  const kpiHeight = 46;
  const kpis = [
    {
      label: 'Total Trip Cost',
      value: formatPdfMoney(analytics.totalTripMinor, trip.currency),
    },
    {
      label: 'Avg / Active',
      value:
        analytics.activeMemberCount > 0
          ? formatPdfMoney(analytics.averagePerActiveMemberMinor, trip.currency)
          : 'N/A (0 active)',
    },
    {
      label: 'Expenses Logged',
      value: String(expenses.length),
    },
    {
      label: 'Transfers Needed',
      value: String(analytics.simplifiedSettlements.length),
    },
  ];

  kpis.forEach((kpi, idx) => {
    const x = margin + idx * (kpiWidth + kpiGap);
    doc.setFillColor(...palette.subtle);
    doc.setDrawColor(...palette.border);
    doc.rect(x, y, kpiWidth, kpiHeight, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...palette.inkSecondary);
    doc.text(kpi.label, x + 8, y + 15);

    doc.setFont('courier', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...palette.inkPrimary);
    doc.text(sanitizePdfText(kpi.value), x + 8, y + 34);
  });
  y += kpiHeight + 24;

  // Section 1: Minimum-Transfer Settlement Checklist
  drawSectionHeading('Settlement Checklist (Minimum Transfers)');

  if (analytics.simplifiedSettlements.length === 0) {
    ensureSpace(22);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(...palette.inkSecondary);
    doc.text('All balances are completely settled. No transfers are needed.', margin, y);
    y += 22;
  } else {
    // Table Header
    ensureSpace(24);
    doc.setFillColor(...palette.subtle);
    doc.setDrawColor(...palette.border);
    doc.rect(margin, y, contentWidth, 22, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...palette.inkSecondary);
    doc.text('#', margin + 8, y + 14.5);
    doc.text('Transfer Instruction', margin + 32, y + 14.5);
    doc.text('Amount', pageWidth - margin - 82, y + 14.5, { align: 'right' });
    doc.text('Status', pageWidth - margin - 10, y + 14.5, { align: 'right' });
    y += 22;

    analytics.simplifiedSettlements.forEach((t, idx) => {
      ensureSpace(24);
      const paid = isTransferPaid(t.fromMemberId, t.toMemberId, t.amountMinor);
      doc.setFillColor(...palette.canvas);
      doc.setDrawColor(...palette.border);
      doc.rect(margin, y, contentWidth, 22, 'FD');

      doc.setFont('courier', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(...palette.inkSecondary);
      doc.text(String(idx + 1).padStart(2, '0'), margin + 8, y + 14.5);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...palette.inkPrimary);
      doc.text(
        sanitizePdfText(`${t.fromName} pays ${t.toName}`),
        margin + 32,
        y + 14.5
      );

      doc.setFont('courier', 'bold');
      doc.text(
        formatPdfMoney(t.amountMinor, trip.currency),
        pageWidth - margin - 82,
        y + 14.5,
        { align: 'right' }
      );

      doc.setFont('helvetica', 'bold');
      if (paid) {
        doc.setTextColor(...palette.sage);
      } else {
        doc.setTextColor(...palette.warning);
      }
      doc.text(paid ? 'PAID' : 'PENDING', pageWidth - margin - 10, y + 14.5, {
        align: 'right',
      });
      y += 22;
    });
    y += 18;
  }

  // Section 2: Individual Breakdown
  drawSectionHeading('Individual Breakdown: Paid vs. Consumed');

  ensureSpace(24);
  doc.setFillColor(...palette.subtle);
  doc.setDrawColor(...palette.border);
  doc.rect(margin, y, contentWidth, 22, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...palette.inkSecondary);
  doc.text('Member', margin + 8, y + 14.5);
  doc.text('Splits', margin + 175, y + 14.5, { align: 'right' });
  doc.text('Total Paid', margin + 275, y + 14.5, { align: 'right' });
  doc.text('Actual Share', margin + 380, y + 14.5, { align: 'right' });
  doc.text('Net Balance', pageWidth - margin - 8, y + 14.5, { align: 'right' });
  y += 22;

  analytics.memberSummaries.forEach((m) => {
    ensureSpace(22);
    doc.setFillColor(...palette.canvas);
    doc.setDrawColor(...palette.border);
    doc.rect(margin, y, contentWidth, 22, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...palette.inkPrimary);
    const memberLabel = sanitizePdfText(m.status === 'left' ? `${m.name} (Left)` : m.name);
    const clippedMember = (doc.splitTextToSize(memberLabel, 130) as string[])[0] || memberLabel;
    doc.text(clippedMember, margin + 8, y + 14.5);

    doc.setFont('courier', 'normal');
    doc.setTextColor(...palette.inkSecondary);
    doc.text(String(m.expenseCountParticipated), margin + 175, y + 14.5, {
      align: 'right',
    });

    doc.setTextColor(...palette.inkPrimary);
    doc.text(formatPdfMoney(m.totalPaidMinor, trip.currency), margin + 275, y + 14.5, {
      align: 'right',
    });
    doc.text(
      formatPdfMoney(m.totalConsumedMinor, trip.currency),
      margin + 380,
      y + 14.5,
      { align: 'right' }
    );

    const netText =
      m.netBalanceMinor === 0
        ? formatPdfMoney(0, trip.currency)
        : m.netBalanceMinor > 0
          ? `+${formatPdfMoney(m.netBalanceMinor, trip.currency)}`
          : `-${formatPdfMoney(Math.abs(m.netBalanceMinor), trip.currency)}`;
    doc.setFont('courier', 'bold');
    if (m.netBalanceMinor > 0) {
      doc.setTextColor(...palette.sage);
    } else if (m.netBalanceMinor < 0) {
      doc.setTextColor(...palette.danger);
    } else {
      doc.setTextColor(...palette.inkSecondary);
    }
    doc.text(netText, pageWidth - margin - 8, y + 14.5, { align: 'right' });
    y += 22;
  });
  y += 18;

  // Section 3: Spending by Category
  const nonZeroCategories = analytics.categoryBreakdown
    .filter((c) => c.amountMinor > 0)
    .sort((a, b) => b.amountMinor - a.amountMinor);

  if (nonZeroCategories.length > 0) {
    drawSectionHeading('Spending by Category');
    ensureSpace(24);
    doc.setFillColor(...palette.subtle);
    doc.setDrawColor(...palette.border);
    doc.rect(margin, y, contentWidth, 22, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...palette.inkSecondary);
    doc.text('Category', margin + 8, y + 14.5);
    doc.text('Items', margin + 270, y + 14.5, { align: 'right' });
    doc.text('Amount', margin + 410, y + 14.5, { align: 'right' });
    doc.text('Share', pageWidth - margin - 8, y + 14.5, { align: 'right' });
    y += 22;

    nonZeroCategories.forEach((cat) => {
      ensureSpace(22);
      doc.setFillColor(...palette.canvas);
      doc.setDrawColor(...palette.border);
      doc.rect(margin, y, contentWidth, 22, 'FD');

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(...palette.inkPrimary);
      doc.text(sanitizePdfText(cat.label), margin + 8, y + 14.5);

      doc.setFont('courier', 'normal');
      doc.setTextColor(...palette.inkSecondary);
      doc.text(String(cat.count), margin + 270, y + 14.5, { align: 'right' });

      doc.setTextColor(...palette.inkPrimary);
      doc.text(formatPdfMoney(cat.amountMinor, trip.currency), margin + 410, y + 14.5, {
        align: 'right',
      });
      doc.text(`${cat.percentage}%`, pageWidth - margin - 8, y + 14.5, { align: 'right' });
      y += 22;
    });
    y += 18;
  }

  // Section 4: Recorded Expenses Ledger
  if (expenses.length > 0) {
    const memberMap = new Map(members.map((m) => [m.id, m.name]));
    drawSectionHeading(`Recorded Expenses (${expenses.length})`);

    ensureSpace(24);
    doc.setFillColor(...palette.subtle);
    doc.setDrawColor(...palette.border);
    doc.rect(margin, y, contentWidth, 22, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...palette.inkSecondary);
    doc.text('Date', margin + 8, y + 14.5);
    doc.text('Expense Title', margin + 78, y + 14.5);
    doc.text('Category', margin + 258, y + 14.5);
    doc.text('Paid By', margin + 332, y + 14.5);
    doc.text('Amount', pageWidth - margin - 8, y + 14.5, { align: 'right' });
    y += 22;

    expenses.forEach((exp) => {
      const titleText = sanitizePdfText(
        `${exp.title}${exp.isFixedAdvance ? ' [Fixed]' : ''}`
      );
      const wrappedTitle = doc.splitTextToSize(titleText, 170) as string[];
      const rowHeight = Math.max(22, wrappedTitle.length * 12 + 10);
      ensureSpace(rowHeight);

      doc.setFillColor(...palette.canvas);
      doc.setDrawColor(...palette.border);
      doc.rect(margin, y, contentWidth, rowHeight, 'FD');

      doc.setFont('courier', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...palette.inkSecondary);
      doc.text(sanitizePdfText(exp.expenseDate.slice(0, 10)), margin + 8, y + 14);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(...palette.inkPrimary);
      doc.text(wrappedTitle, margin + 78, y + 14);

      doc.setFontSize(8);
      doc.setTextColor(...palette.inkSecondary);
      const catShort = sanitizePdfText(CATEGORY_LABELS[exp.category].split(' ')[0]);
      doc.text((doc.splitTextToSize(catShort, 66) as string[])[0] || catShort, margin + 258, y + 14);

      const paidByName = sanitizePdfText(memberMap.get(exp.paidByMemberId) || 'Member');
      doc.text((doc.splitTextToSize(paidByName, 82) as string[])[0] || paidByName, margin + 332, y + 14);

      doc.setFont('courier', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(...palette.inkPrimary);
      doc.text(formatPdfMoney(exp.amountMinor, trip.currency), pageWidth - margin - 8, y + 14, {
        align: 'right',
      });

      y += rowHeight;
    });
  }

  doc.save(`${trip.joinCode}_settlement_summary.pdf`);
}
