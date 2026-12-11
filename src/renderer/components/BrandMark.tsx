import React from 'react';

export const BrandMark: React.FC<{ size?: 'sm' | 'md' }> = ({ size = 'sm' }) => (
  <span className={`font-bold tracking-tight text-white ${size === 'md' ? 'text-base' : 'text-sm'}`}>Lecture Studio</span>
);
