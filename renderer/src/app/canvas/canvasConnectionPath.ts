export function canvasConnectionPath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  sourcePosition: string,
  targetPosition: string,
) {
  const sourceDirection = sourcePosition === 'left' ? -1 : 1;
  const targetDirection = targetPosition === 'left' ? -1 : 1;
  const deltaX = targetX - sourceX;
  const halfGap = Math.abs(deltaX) / 2;
  const facing = sourceDirection !== targetDirection && deltaX * sourceDirection > 0;
  const reach = facing ? halfGap : Math.min(120, Math.max(1, halfGap));
  const sourceControlX = sourceX + sourceDirection * reach;
  const targetControlX = targetX + targetDirection * reach;

  return `M ${sourceX} ${sourceY} C ${sourceControlX} ${sourceY}, ${targetControlX} ${targetY}, ${targetX} ${targetY}`;
}
