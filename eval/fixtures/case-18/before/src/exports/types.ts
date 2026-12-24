export interface ExportJob {
  id: string;
  table: string;
}

export interface ExportSource {
  pages(table: string): AsyncIterable<string[][]>;
  store(id: string, csv: string): Promise<void>;
}
