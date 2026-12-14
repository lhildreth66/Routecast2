import React, { useEffect, useState } from 'react';
import { getPlace, gpsText } from '../deviceLocation';

// Mounted only for an Android GPS fix. Never hold up the finder for geocoding.
export default function AndroidGpsText({ lat, lon }: { lat: number; lon: number }) {
  const [label, setLabel] = useState<{ lat: number; lon: number; place: string }>();
  useEffect(() => {
    let active = true;
    getPlace(lat, lon).then(place => {
      if (active) setLabel({ lat, lon, place });
    });
    return () => { active = false; };
  }, [lat, lon]);
  return <>{gpsText(lat, lon, label?.lat === lat && label.lon === lon ? label.place : '')}</>;
}
