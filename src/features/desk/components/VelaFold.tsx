import React from 'react';
import { ProductMark, type ProductLines } from '../../../components/ui/ProductMark';

import './VelaFold.css';

const sail: ProductLines = {
  blue: 'M29 3 C48 14 63 37 67 56 C68 60 66 62 62 62 C54 62 47 62 39 62 C39 62 39 62 39 62 C51 61 63 59 62 56 C57 36 45 16 29 3 C29 3 29 3 29 3Z',
  green: 'M33 10 C36 14 38 19 38 25 C39 32 36 39 32 45 C26 54 16 60 10 66 C10 66 10 66 10 66 C18 55 24 48 30 35 C32 30 33 26 33.5 21 C34 17 34 13 33 10Z',
  silver: 'M14 63 C28 54 39 55 43 47 C47 40 45 31 43 24 C43 24 43 24 43 24 C48 29 52 42 49 50 C48 53 46 54 42 55 C31 57 24 58 14 63 C14 63 14 63 14 63Z',
};

export const VelaFold = ({ className }: { className?: string }) => (
  <ProductMark className={className} lines={sail}>
    <g className="vela-wake">
      <path fill="#99b853" d="M5 69 Q20 62 39 67 Q53 71 63 69 Q55 73 39 70 Q19 65 5 69Z" />
      <path fill="#afc3d6" d="M4 70 Q18 61 38 65 Q56 69 67 65 Q58 72 38 67 Q20 64 4 70Z" />
    </g>
  </ProductMark>
);
