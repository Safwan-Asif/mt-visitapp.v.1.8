/**
 * Authoritative PJP & Executive Roster Types.
 * Runtime data is loaded exclusively from configured Google Sheets via authenticated server APIs.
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
