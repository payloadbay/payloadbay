/** A crate with its tape, standing at the origin: 36 wide, 30 high. */
function Crate() {
	return (
		<g className='fill-surface stroke-muted'>
			<rect x='-18' y='-30' width='36' height='30' rx='4' />
			<path d='M-5 -30v10h10v-10' />
		</g>
	);
}

const frame = {
	viewBox: "0 0 280 132",
	fill: "none",
	strokeWidth: 2,
	strokeLinecap: "round",
	strokeLinejoin: "round",
	"aria-hidden": true,
	className: "h-auto w-70 max-w-full",
} as const;

/** Three loading bays. The one in the middle is open and its crate is missing. */
export function EmptyBayScene() {
	const door = (x: number) => `M${x} 112V46a14 14 0 0 1 14-14h36a14 14 0 0 1 14 14v66`;

	return (
		<svg {...frame}>
			<path d='M8 112h264' className='stroke-border' />
			{[24, 192].map((x) => (
				<g key={x}>
					<path d={door(x)} className='stroke-border' />
					<path d={`M${x + 12} 52h40M${x + 12} 62h40`} className='stroke-border' />
					<g transform={`translate(${x + 32} 112)`}>
						<Crate />
					</g>
				</g>
			))}
			<path d={door(108)} className='fill-accent-soft stroke-accent' />
			<rect x='122' y='82' width='36' height='30' rx='4' strokeDasharray='4 5' className='stroke-accent' />
		</svg>
	);
}

/** A crate that slid off the loading dock and lies tipped over in front of it. */
export function DroppedCrateScene() {
	return (
		<svg {...frame}>
			<path d='M8 112h264' className='stroke-border' />
			<path d='M24 112V70a6 6 0 0 1 6-6h96a6 6 0 0 1 6 6v42' className='fill-surface stroke-border' />
			<path d='M44 82v14M64 82v14M84 82v14M104 82v14' className='stroke-border' />
			<g transform='translate(58 64)'>
				<Crate />
			</g>
			<path d='M88 44c44-20 86-10 100 18' strokeDasharray='4 5' className='stroke-danger' />
			<g transform='translate(216 112) rotate(24) translate(-18 0)'>
				<Crate />
			</g>
			<path d='M172 104l-9-4M178 92l-7-7M230 104l9-4' className='stroke-danger' />
		</svg>
	);
}
