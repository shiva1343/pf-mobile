// Made-up demo messages (fake accounts, names and references) for "Try it with sample data".
const T = [
  [1, 'Update! INR 85,000.00 deposited in HDFC Bank A/c XX1234 on {d} for NEFT Cr-DEMO0001-EXAMPLE CORP-SALARY.Avl bal INR 92,410.00.'],
  [1, 'Sent Rs.18000.00 From HDFC Bank A/C *1234 To house.owner@okhdfc On {d} Ref 900000000001 Not You? Call the bank'],
  [2, 'Sent Rs.412.00 From HDFC Bank A/C *1234 To SWIGGY On {d} Ref 900000000002'],
  [3, 'INR 1,860.00 debited A/c no. XX5678 {d}, 09:12:01 UPI/P2M/900000000003/BLINKIT Not you? - Axis Bank'],
  [4, 'Rs.2,499.00 spent on HDFC Bank Card x9012 at AMAZON on {d}. Not You? Call the bank'],
  [5, 'ICICI Bank Acct XX345 debited for Rs 186.00 on {d}; UBER INDIA credited. UPI:900000000004.'],
  [6, 'Dear UPI user A/C X6789 debited by 60.0 on date {d} trf to CHAI POINT Refno 900000000005. -SBI'],
  [7, 'Sent Rs.299.00 from Kotak Bank AC X4321 to airtel.prepaid@ybl on {d}.UPI Ref 900000000006.'],
  [8, 'Rs.649.00 spent on HDFC Bank Card x9012 at NETFLIX on {d}.'],
  [9, 'Received Rs.1500.00 in your HDFC Bank A/c xx1234 from friend.demo@okaxis on {d}. UPI Ref 900000000007.'],
  [10, 'INR 3,120.00 debited A/c no. XX5678 {d}, 19:40:00 UPI/P2M/900000000008/BIGBASKET - Axis Bank'],
  [11, 'Rs.5000.00 withdrawn at ATM DEMO0001 using HDFC Bank Debit Card xx1234 on {d}. Avl bal Rs.61,240.00.'],
  [12, 'Sent Rs.540.00 From HDFC Bank A/C *1234 To ZOMATO On {d} Ref 900000000009'],
  [14, 'Rs.899.00 spent on your SBI Credit Card ending 2468 at BOOKMYSHOW on {d}.'],
  [15, 'Sent Rs.5000.00 from Kotak Bank AC X4321 to zerodha.broking@hdfcbank on {d}.UPI Ref 900000000010.'],
  [16, 'ICICI Bank Acct XX345 debited for Rs 1,200.00 on {d}; APOLLO PHARMACY credited. UPI:900000000011.'],
  [18, 'Rs.3,999.00 spent on HDFC Bank Card x9012 at MYNTRA on {d}.'],
  [20, 'Refund of Rs.999.00 from MYNTRA has been credited to your HDFC Bank Credit Card xx9012 on {d}.'],
  [21, 'Sent Rs.1,150.00 From HDFC Bank A/C *1234 To INDIAN OIL On {d} Ref 900000000012'],
  [23, 'INR 2,240.00 debited A/c no. XX5678 {d}, 11:00:00 UPI/P2M/900000000013/DMART - Axis Bank'],
];

const pad = (n) => String(n).padStart(2, '0');

export function SAMPLE_SMS(now = new Date()) {
  const out = [];
  for (const back of [1, 0]) {
    const y = now.getFullYear();
    const m = now.getMonth() - back;
    for (const [day, text] of T) {
      const d = new Date(y, m, day);
      if (d > now) continue;
      const dd = `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${String(d.getFullYear()).slice(2)}`;
      // Make refs unique per month so both months import.
      const t = text.replace('{d}', dd).replace(/9000000000(\d\d)/, (_, n) => `9${back}${pad(d.getMonth() + 1)}0000000${n}`.slice(0, 12));
      out.push({ text: t, date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` });
    }
  }
  return out;
}
