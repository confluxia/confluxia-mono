declare module 'circomlibjs' {
  type Field = { toObject(value: Uint8Array): bigint }
  export function buildPedersenHash(): Promise<{
    hash(value: Uint8Array): Uint8Array
    babyJub: { unpackPoint(data: Uint8Array): [Uint8Array, Uint8Array] | null; F: Field }
  }>
  export function buildMimcSponge(): Promise<{
    multiHash(values: bigint[]): Uint8Array
    F: Field
  }>
}
declare module 'process/browser' {
  const process: NodeJS.Process
  export default process
}

