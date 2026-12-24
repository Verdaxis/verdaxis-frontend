import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorText } from './artifacts/cardParts';

/** The first field of a form that is not valid, and the translation key of what to enter there. */
export interface FieldProblem<Field extends string> {
  field: Field;
  key: string;
}

/**
 * Shows the problem of a form at its field: spread `invalidProps(field)` on
 * the input and render `problemText(field)` after its label, not in it, so
 * the message does not become part of the name. A new problem moves the focus
 * to its field in `formRef`.
 */
export function useFieldProblem<Field extends string>() {
  const { t } = useTranslation('desk');
  const messageId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [problem, setProblem] = useState<FieldProblem<Field> | null>(null);

  useEffect(() => {
    if (problem) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [problem]);

  const invalidProps = (field: Field) => (
    problem?.field === field ? { 'aria-invalid': true, 'aria-describedby': messageId } : undefined
  );
  const problemText = (field: Field) => (
    problem?.field === field ? <ErrorText id={messageId} message={t(problem.key)} /> : null
  );
  return { formRef, setProblem, invalidProps, problemText };
}
