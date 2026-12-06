"use client";

import { useCallback, useEffect, useState, isValidElement, type ReactNode } from "react";
import useEmblaCarousel from "embla-carousel-react";
import { Button } from "@heroui/react";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";

export interface CarouselProps {
	slides: ReactNode[];
	label: string;
	loop?: boolean;
	thumbnails?: ReactNode[];
	direction?: "ltr" | "rtl";
}

export function Carousel({ slides, label, loop = false, thumbnails, direction = "ltr" }: CarouselProps) {
	const [ref, api] = useEmblaCarousel({ loop, direction });

	const [selected, setSelected] = useState(0);
	const [canPrevious, setCanPrevious] = useState(false);
	const [canNext, setCanNext] = useState(false);

	const update = useCallback(() => {
		if (api) {
			setSelected(api.selectedScrollSnap());
			setCanPrevious(api.canScrollPrev());
			setCanNext(api.canScrollNext());
		}
	}, [api]);

	useEffect(() => {
		if (!api) return;
		const initialFrame = requestAnimationFrame(update);
		api.on("select", update).on("reInit", update);

		return () => {
			cancelAnimationFrame(initialFrame);
			api.off("select", update).off("reInit", update);
		};
	}, [api, update]);

	if (!slides.length)
		return (
			<section aria-label={label} className='rounded-xl bg-default p-8 text-center text-muted'>
				No slides
			</section>
		);

	return (
		<section
			className='relative min-w-0'
			dir={direction}
			aria-label={label}
			aria-roledescription='carousel'
			tabIndex={0}
			onKeyDown={(event) => {
				const target = event.target as HTMLElement;
				if (event.ctrlKey || event.metaKey || event.altKey || target.matches("input,textarea,select") || target.isContentEditable) return;
				if (event.key === (direction === "rtl" ? "ArrowLeft" : "ArrowRight")) {
					event.preventDefault();
					api?.scrollNext();
				} else if (event.key === (direction === "rtl" ? "ArrowRight" : "ArrowLeft")) {
					event.preventDefault();
					api?.scrollPrev();
				}
			}}
		>
			<div className='relative'>
				<div className='overflow-hidden rounded-xl' data-slot='carousel-viewport' ref={ref}>
					<div className='flex touch-pan-y touch-pinch-zoom'>
						{slides.map((slide, index) => (
							<div className='min-w-0 flex-[0_0_100%]' key={isValidElement(slide) ? (slide.key ?? index) : index} role='group' aria-roledescription='slide' aria-label={`${index + 1} of ${slides.length}`} inert={selected !== index}>
								{slide}
							</div>
						))}
					</div>
				</div>
				<div className='pointer-events-none absolute inset-0'>
					<Button isIconOnly variant='secondary' size='sm' className='pointer-events-auto absolute top-1/2 z-[1] -translate-y-1/2 start-3' aria-label='Previous slide' isDisabled={!canPrevious} onPress={() => api?.scrollPrev()}>
						<IconChevronLeft size={18} />
					</Button>

					<Button isIconOnly variant='secondary' size='sm' className='pointer-events-auto absolute top-1/2 z-[1] -translate-y-1/2 end-3' aria-label='Next slide' isDisabled={!canNext} onPress={() => api?.scrollNext()}>
						<IconChevronRight size={18} />
					</Button>
				</div>
			</div>
			{!thumbnails && (
				<div role='group' aria-label='Choose slide' className='mt-4 flex justify-center gap-2'>
					{slides.map((_, index) => (
						<Button key={index} isIconOnly size='sm' variant='ghost' className='group size-6 min-h-6 min-w-6 p-2' aria-label={`Go to slide ${index + 1}`} aria-current={selected === index ? "true" : undefined} onPress={() => api?.scrollTo(index)}>
							<span className='bg-muted group-aria-[current=true]:bg-accent size-2 rounded-full transition-[background-color,width] duration-150 motion-reduce:transition-none' />
						</Button>
					))}
				</div>
			)}
			{thumbnails && (
				<div className='-mx-1 mt-4 flex gap-3 overflow-x-auto p-1' role='group' aria-label='Slide previews'>
					{slides.map((_, index) => (
						<Button key={index} variant='ghost' className='size-16 flex-[0_0_64px] overflow-hidden rounded-[calc(var(--radius)*2)] p-0 opacity-100 hover:bg-transparent hover:opacity-85 aria-[current=true]:shadow-[0_0_0_2px_var(--accent)]' data-slot='carousel-thumbnail' aria-label={`Preview slide ${index + 1}`} aria-current={selected === index ? "true" : undefined} onPress={() => api?.scrollTo(index)}>
							{thumbnails[index] ?? index + 1}
						</Button>
					))}
				</div>
			)}
			<p className='sr-only' aria-live='polite'>
				Slide {selected + 1} of {slides.length}
			</p>
		</section>
	);
}
