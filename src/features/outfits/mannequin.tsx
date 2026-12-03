import {
  calculateMannequin,
  mannequinShapes,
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
  const { fill, head, paths } = mannequinShapes(calculateMannequin(settings));

  return (
    <svg
      aria-label={label}
      className={className}
      data-testid="mannequin-preview"
      role="img"
      viewBox={`0 0 ${mannequinViewBox.width} ${mannequinViewBox.height}`}
    >
      <g fill={fill}>
        <circle cx={head.cx} cy={head.cy} r={head.r} />
        {paths.map((path) => (
          <path
            d={path.d}
            data-testid={path.id === "torso" ? "mannequin-torso" : undefined}
            key={path.id}
          />
        ))}
      </g>
    </svg>
  );
}
