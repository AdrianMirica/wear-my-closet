import {
  calculateMannequin,
  mannequinViewBox,
  type MannequinSettings,
} from "./mannequin-geometry";

export function Mannequin({
  settings,
  label,
  className = "h-56 w-auto max-w-full",
}: {
  settings: MannequinSettings;
  label: string;
  className?: string;
}) {
  const figure = calculateMannequin(settings);
  const {
    ankleY,
    bottom,
    centerX: x,
    handY,
    headRadius: head,
    height,
    hip,
    hipY,
    kneeY,
    shoulder,
    shoulderY,
    skinColor,
    top,
    waist,
    waistY,
  } = figure;

  return (
    <svg
      aria-label={label}
      className={className}
      data-testid="mannequin-preview"
      role="img"
      viewBox={`0 0 ${mannequinViewBox.width} ${mannequinViewBox.height}`}
    >
      <g fill={skinColor}>
        <circle cx={x} cy={top + head + 2} r={head} />
        <path
          d={`M ${x - hip + 4} ${hipY}
            Q ${x - hip - 2} ${hipY + height * 0.08} ${x - hip * 0.75} ${kneeY}
            L ${x - hip * 0.6} ${ankleY}
            Q ${x - hip * 0.8} ${bottom - 2} ${x - hip - 3} ${bottom}
            L ${x - 6} ${bottom}
            L ${x - 7} ${ankleY}
            L ${x - 5} ${kneeY}
            L ${x} ${hipY + height * 0.02}
            Z`}
        />
        <path
          d={`M ${x + hip - 4} ${hipY}
            Q ${x + hip + 2} ${hipY + height * 0.08} ${x + hip * 0.75} ${kneeY}
            L ${x + hip * 0.6} ${ankleY}
            Q ${x + hip * 0.8} ${bottom - 2} ${x + hip + 3} ${bottom}
            L ${x + 6} ${bottom}
            L ${x + 7} ${ankleY}
            L ${x + 5} ${kneeY}
            L ${x} ${hipY + height * 0.02}
            Z`}
        />
        <path
          d={`M ${x - shoulder + 7} ${shoulderY}
            Q ${x - shoulder - 10} ${shoulderY + 2} ${x - shoulder - 12} ${waistY - 8}
            L ${x - hip - 14} ${handY - 7}
            Q ${x - hip - 15} ${handY + 9} ${x - hip - 5} ${handY + 9}
            L ${x - waist + 2} ${waistY + 3}
            L ${x - shoulder + 15} ${shoulderY + 12}
            Z`}
        />
        <path
          d={`M ${x + shoulder - 7} ${shoulderY}
            Q ${x + shoulder + 10} ${shoulderY + 2} ${x + shoulder + 12} ${waistY - 8}
            L ${x + hip + 14} ${handY - 7}
            Q ${x + hip + 15} ${handY + 9} ${x + hip + 5} ${handY + 9}
            L ${x + waist - 2} ${waistY + 3}
            L ${x + shoulder - 15} ${shoulderY + 12}
            Z`}
        />
        <path
          data-testid="mannequin-torso"
          d={`M ${x - head * 0.45} ${top + head * 1.8}
            L ${x - head * 0.5} ${shoulderY - 8}
            Q ${x - shoulder + 2} ${shoulderY - 5} ${x - shoulder} ${shoulderY + 4}
            Q ${x - shoulder + 5} ${waistY - 15} ${x - waist} ${waistY}
            L ${x - hip} ${hipY}
            Q ${x} ${hipY + height * 0.08} ${x + hip} ${hipY}
            L ${x + waist} ${waistY}
            Q ${x + shoulder - 5} ${waistY - 15} ${x + shoulder} ${shoulderY + 4}
            Q ${x + shoulder - 2} ${shoulderY - 5} ${x + head * 0.5} ${shoulderY - 8}
            L ${x + head * 0.45} ${top + head * 1.8}
            Z`}
        />
      </g>
    </svg>
  );
}
