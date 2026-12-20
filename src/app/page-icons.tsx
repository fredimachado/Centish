import { G, Path, Rect, Svg } from '@soundor/react/svg';
import type { JSX } from 'react';

export type PageIconProps = {
  readonly color: string;
};

const pageIcon = {
  width: 20,
  height: 20,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  accessible: false,
} as const;

export function AmpIcon({ color }: PageIconProps): JSX.Element {
  return (
    <Svg {...pageIcon} color={color}>
      <Path d="M3 2V22" strokeWidth={1.4} />
      <Rect x={1.3} y={3.3} width={3.4} height={2.6} rx={0.8} fill="currentColor" stroke="none" />
      <Path d="M7.5 2V22" strokeWidth={1.4} />
      <Rect x={5.8} y={11.1} width={3.4} height={2.6} rx={0.8} fill="currentColor" stroke="none" />
      <Path d="M12 2V22" strokeWidth={1.4} />
      <Rect x={10.3} y={17.1} width={3.4} height={2.6} rx={0.8} fill="currentColor" stroke="none" />
      <Path d="M16.5 2V22" strokeWidth={1.4} />
      <Rect x={14.8} y={15.1} width={3.4} height={2.6} rx={0.8} fill="currentColor" stroke="none" />
      <Path d="M21 2V22" strokeWidth={1.4} />
      <Rect x={19.3} y={5.1} width={3.4} height={2.6} rx={0.8} fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function InputIcon({ color }: PageIconProps): JSX.Element {
  return (
    <Svg {...pageIcon} color={color}>
      <G transform="translate(11.5 9.5) rotate(45)">
        <Path d="M-1.2 -7.6V-8.4L0 -9.6L1.2 -8.4V-7.6Z" />
        <Rect x={-1.5} y={-7.6} width={3} height={0.8} fill="currentColor" stroke="none" />
        <Path d="M-0.75 -6.8V-1.8M0.75 -6.8V-1.8" />
        <Path d="M-1.9 -1.8H1.9V4.4L1 5.8H-1L-1.9 4.4Z" />
        <Path d="M-1.9 0.1H1.9" />
      </G>
      <Path d="M7.4 13.6L5.2 15.8a3.2 3.2 0 0 0 4.52 4.52L16.8 13.2a2.4 2.4 0 0 1 3.4 3.4L14.6 22.2" />
    </Svg>
  );
}
