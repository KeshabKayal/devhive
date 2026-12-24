export interface Account {
  id: string;
  name: string;
}

export interface StorageApi {
  usage(accountId: string): Promise<{ bytes: number }>;
}

export interface ReportLine {
  account: string;
  bytes: number;
}
