/** 四门车窗开闭汇总：任一已上报窗口为开即未关；全部已上报窗口为关即已关；全缺报才为未知。 */
export function deriveWindowOpen(flags: readonly (boolean | null)[]): boolean | null {
  if (flags.some(open => open === true)) return true;
  if (flags.some(open => open === false)) return false;
  return null;
}
