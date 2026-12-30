import React from 'react';
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { VelaFold } from '../VelaFold';

const outlines = (mark: Element, group: string) => Array.from(mark.querySelectorAll(`.vela-mark__${group} path`));
const commands = (outline: string) => outline.replace(/[^a-z]/gi, '');

it('draws the ribbons and the sails, so a browser that cannot morph can still show both', () => {
  const { container } = render(<VelaFold />);
  const ribbons = outlines(container, 'ribbons').map(path => path.getAttribute('d')!);
  const sails = outlines(container, 'sails') as SVGPathElement[];
  expect(ribbons).toHaveLength(3);
  expect(sails).toHaveLength(3);
  sails.forEach((path, index) => {
    const sail = path.getAttribute('d')!;
    expect(sail).not.toBe(ribbons[index]);
    // Only outlines with the same commands morph.
    expect(commands(sail)).toBe(commands(ribbons[index]));
    expect(path.style.getPropertyValue('--ribbon')).toBe(`path("${ribbons[index]}")`);
    expect(path.style.getPropertyValue('--sail')).toBe(`path("${sail}")`);
  });
});

it('gives each mark on the page its own gradients', () => {
  const { container } = render(<><VelaFold /><VelaFold /></>);
  const ids = Array.from(container.querySelectorAll('linearGradient')).map(gradient => gradient.id);
  expect(new Set(ids).size).toBe(6);
  container.querySelectorAll('svg').forEach(mark => {
    const own = Array.from(mark.querySelectorAll('linearGradient')).map(gradient => `url(#${gradient.id})`);
    expect(outlines(mark, 'ribbons').map(path => path.getAttribute('fill'))).toEqual(own);
    expect(outlines(mark, 'sails').map(path => path.getAttribute('fill'))).toEqual(own);
  });
});
