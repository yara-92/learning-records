export const parentOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/'
export const baseName = (p) => p.slice(p.lastIndexOf('/') + 1)
