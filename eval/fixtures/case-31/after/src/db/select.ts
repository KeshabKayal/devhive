import { pool } from './pool.js';

type Filter = { column: string; op: '=' | '>' | '<'; value: unknown } | { column: string; op: 'in'; value: string[] };

export class SelectQuery {
  private readonly filters: Filter[] = [];
  private max = 100;

  constructor(
    private readonly table: string,
    private readonly columns: string[],
  ) {}

  where(filter: Filter): this {
    this.filters.push(filter);
    return this;
  }

  limit(max: number): this {
    this.max = max;
    return this;
  }

  async all<T extends object>(): Promise<T[]> {
    const params: unknown[] = [];
    const conditions = this.filters.map((filter) => {
      if (filter.op === 'in') return `${filter.column} IN (${filter.value.map((v) => `'${v}'`).join(', ')})`;
      params.push(filter.value);
      return `${filter.column} ${filter.op} $${params.length}`;
    });
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await pool.query<T & Record<string, unknown>>(
      `SELECT ${this.columns.join(', ')} FROM ${this.table}${where} LIMIT ${this.max}`,
      params,
    );
    return rows;
  }
}
