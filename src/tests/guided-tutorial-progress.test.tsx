import React from 'react';
import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Props, TooltipRenderProps } from 'react-joyride';

vi.mock('react-joyride', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-joyride')>(),
  default: ({ steps, stepIndex, tooltipComponent: Tooltip }: Props) => {
    const View = Tooltip as React.ComponentType<Partial<TooltipRenderProps>>;
    const step = { ...steps[stepIndex!], styles: {} } as unknown as TooltipRenderProps['step'];
    return <View index={stepIndex} step={step} />;
  },
}));
vi.mock('../context/TutorialContext', () => ({ useTutorial: () => ({ isRunning: true, complete: vi.fn() }) }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));

import { GuidedTutorial, getGuidedTutorialStepDefinitions } from '../components/GuidedTutorial';
import { loadNamespace } from '../i18n';

it.each(['BUYER', 'SUPPLIER'] as const)('says which step of the %s tour is open', async (mode) => {
  await loadNamespace('tutorial');
  render(<GuidedTutorial viewMode={mode} />);
  expect(await screen.findByText(`Step 1 of ${getGuidedTutorialStepDefinitions(mode).length}`)).toBeTruthy();
});
