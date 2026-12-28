import React from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import MarkdownRenderer from '../../../../components/ui/MarkdownRenderer';

it('keeps currency, signed spreads and provenance in a concise assistant reply', () => {
  const { container } = render(<MarkdownRenderer content={'Singapore B30\n\n- **Best bid:** $1,095.00/mt\n- **Best ask:** $1,115.00/mt\n\n**DEMO** · -$20.00/mt'} />);
  expect(screen.getAllByRole('listitem').map(node => node.textContent)).toEqual([
    'Best bid: $1,095.00/mt', 'Best ask: $1,115.00/mt',
  ]);
  expect(screen.getByText('DEMO').tagName).toBe('STRONG');
  expect(container.textContent).toContain('-$20.00/mt');
  expect(container.textContent).not.toContain('**');
});

it('preserves missing prices, literal currencies and Chinese column order', () => {
  render(<MarkdownRenderer content={'| 港口 | 买价 | 卖价 |\n| --- | ---: | ---: |\n| 新加坡 | | $1,115 |'} />);
  expect(screen.getAllByRole('cell').map(cell => cell.textContent)).toEqual(['新加坡', '', '$1,115']);
});

it('keeps offer text inert and never drops an ambiguous row', () => {
  const text = '<button>Buy</button> [submit](https://example.org)\n\n| A | B |\n| --- | --- |\n| $3 | $4 | $5 |';
  const { container } = render(<MarkdownRenderer content={text} />);
  expect(container.querySelector('a,button,table')).toBeNull();
  expect(container.textContent).toContain('<button>Buy</button>');
  expect(container.textContent).toContain('| $3 | $4 | $5 |');
});
