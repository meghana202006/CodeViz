'use client';

import { useCallback, useRef, useState } from 'react';

/** Keeps the live buffer in a ref so Run can read it without waiting on a render. */
export function useEditorSource(initial: string) {
  const [source, setSource] = useState(initial);
  const sourceRef = useRef(initial);

  const onChange = useCallback((value: string | undefined) => {
    const next = value ?? '';
    sourceRef.current = next;
    setSource(next);
  }, []);

  const getSource = useCallback(() => sourceRef.current, []);

  return { source, onChange, getSource };
}
