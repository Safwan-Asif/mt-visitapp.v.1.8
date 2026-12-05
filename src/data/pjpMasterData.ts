/**
 * Google Sheet Master PJP Dataset & Executive Roster
 * Source: MT_PJP Dataset & Google Sheet Link:
 * https://docs.google.com/spreadsheets/d/1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI/edit?usp=sharing
 */

export interface ExecutiveProfile {
  name: string;
  username: string;
  repId: string;
  rawRepId?: string;
  repRoster?: string;
  territory: string;
  role: string;
}

export interface MasterOutletRecord {
  id: string;
  name: string;
  rawName: string;
  branch: string;
  address: string;
  executive: string;
  repId?: string;
  code?: string;
  account?: string;
  channel?: 'Hypermarket' | 'Supermarket' | 'Express';
  latitude?: number;
  longitude?: number;
}

export interface PjpVisitRow {
  date: string;
  day: string;
  repId?: string;
  executive: string;
  account: string;
  outlet: string;
  code: string;
  sapCode?: string;
  area: string;
  visitOrder?: number;
  plannedCategories?: string[];
  latitude?: number;
  longitude?: number;
}

export const PJP_GOOGLE_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI/edit?usp=sharing';
export const PJP_GOOGLE_SHEET_ID = '1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI';

export const ALL_EXECUTIVE_PROFILES: ExecutiveProfile[] = [
  {
    "name": "Safwan Asif",
    "username": "safwan_asif",
    "repId": "#19",
    "territory": "Qatar Modern Trade",
    "role": "Senior Merchandiser Executive"
  },
  {
    "name": "SHYJU PUTHALATH KUNIYIL",
    "username": "shyju_puthalath",
    "repId": "#101",
    "territory": "Al Meera & Safari Zone",
    "role": "Modern Trade Executive"
  },
  {
    "name": "NIZAMUDEEN ABDUL MAJEED ABDUL MAJEE",
    "username": "nizamudeen_abdul",
    "repId": "#102",
    "territory": "FFC & Airport Modern Trade",
    "role": "Modern Trade Executive"
  },
  {
    "name": "JOSEPH MEHAL VINCILO",
    "username": "joseph_mehal",
    "repId": "#103",
    "territory": "Wakra & Grand Mall Sector",
    "role": "Modern Trade Executive"
  },
  {
    "name": "SK IMRAN AHMED",
    "username": "sk_imran_ahmed",
    "repId": "#104",
    "territory": "Carrefour & Monoprix Zone",
    "role": "Modern Trade Executive"
  },
  {
    "name": "MOHAMED CASIM NISHAD",
    "username": "mohamed_casim",
    "repId": "#105",
    "territory": "North & West Modern Trade",
    "role": "Modern Trade Executive"
  },
  {
    "name": "JUNAID ABDUL KAREEM VADAKKAY AZHIKK",
    "username": "junaid_abdul_kareem",
    "repId": "#106",
    "territory": "Rawabi & Budget Sector",
    "role": "Modern Trade Executive"
  },
  {
    "name": "SHAFEEQ PUNNILATH ABDUL RAHIMAN",
    "username": "shafeeq_punnilath",
    "repId": "#107",
    "territory": "Saudia & Regency Zone",
    "role": "Modern Trade Executive"
  },
  {
    "name": "THAJUDEEN ABDUL MAJEED ALI AHMMED",
    "username": "thajudeen_abdul_majeed",
    "repId": "#108",
    "territory": "Lulu Hypermarkets Sector",
    "role": "Modern Trade Executive"
  },
  {
    "name": "SIRAJ MOHAMMED ABDUL AZIZ",
    "username": "siraj_mohammed",
    "repId": "#109",
    "territory": "Central Modern Trade",
    "role": "Modern Trade Executive"
  }
];

export const MASTER_PJP_OUTLETS: MasterOutletRecord[] = [];

export const PJP_SCHEDULE_VISITS: PjpVisitRow[] = [];

/**
 * Filter all master outlets mapped to a specific executive.
 */
export function getMasterOutletsForExecutive(execName: string): MasterOutletRecord[] {
  return [];
}

/**
 * Get route outlets for an executive for today or default active schedule.
 */
export function getPjpRouteForExecutive(execName: string, dateStr?: string): PjpVisitRow[] {
  return [];
}
