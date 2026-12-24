export interface Zipper {
  directory(path: string): Promise<Buffer>;
}
