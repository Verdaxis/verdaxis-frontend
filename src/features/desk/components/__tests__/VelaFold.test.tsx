import React from 'react';
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ProductMark } from '../../../../components/ui/ProductMark';
import { VelaFold } from '../VelaFold';

it('pairs each Verdaxis line with a compatible sail and an independent gradient', () => {
  const { container } = render(<><ProductMark /><VelaFold /><VelaFold /></>);
  const [brand, header, call] = Array.from(container.querySelectorAll('svg'));
  const lines = (svg: SVGSVGElement) => Array.from(svg.querySelectorAll('path')).filter(line => line.parentNode === svg);
  expect(lines(call)).toHaveLength(3);
  lines(call).forEach((line, i) => {
    const from = lines(brand)[i].getAttribute('d')!;
    expect(line.style.getPropertyValue('--brand-line')).toBe(`path("${from}")`);
    const to = line.getAttribute('d')!;
    expect(to).toBe(lines(header)[i].getAttribute('d'));
    expect(to.replace(/[^a-z]/gi, '')).toBe(from.replace(/[^a-z]/gi, ''));
    const gradient = call.querySelectorAll('linearGradient')[i];
    expect(line.getAttribute('fill')).toBe(`url(#${gradient.id})`);
    expect(gradient.id).not.toBe(header.querySelectorAll('linearGradient')[i].id);
  });
});
