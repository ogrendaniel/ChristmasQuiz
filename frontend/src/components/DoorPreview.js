import React, { useState } from 'react';
import './QuizPage.css';

export default function DoorPreview({ day, imageUrl, hasVideo }) {
  const [failedImage, setFailedImage] = useState(null);
  const showImage = imageUrl && imageUrl !== failedImage;

  return (
    <span className="door-preview" aria-hidden="true">
      {showImage && (
        <img src={imageUrl} alt="" loading="lazy" decoding="async" onError={() => setFailedImage(imageUrl)} />
      )}
      <span className="door-preview-day">{day}</span>
      {hasVideo && <span className="door-play" />}
      {!showImage && !hasVideo && <span className="door-preview-check">✓</span>}
    </span>
  );
}
