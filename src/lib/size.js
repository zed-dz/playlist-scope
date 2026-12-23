export const fmtSize = (b) => b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b > 1e6 ? `${Math.round(b / 1e6)} MB` : b > 1e3 ? `${Math.round(b / 1e3)} KB` : `${b || 0} B`;
