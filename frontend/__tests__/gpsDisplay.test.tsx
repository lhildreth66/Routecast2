import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Platform, Text } from 'react-native';
import * as Location from 'expo-location';
import LocationSearchBox from '../lib/components/LocationSearchBox';

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-location', () => ({ reverseGeocodeAsync: jest.fn() }));

const props = {
  lat: '35.999075', lon: '-78.910132', locationLabel: null, locationLoading: false,
  locationQuery: '', suggestions: [], showSuggestions: false,
  handleLocationQueryChange: jest.fn(), selectSuggestion: jest.fn(),
  clearManualLocation: jest.fn(), triggerGps: jest.fn(), setShowSuggestions: jest.fn(),
};

test('Android renders an unrestricted GPS row immediately and ignores an obsolete city', async () => {
  const os = Platform.OS;
  Object.assign(Platform, { OS: 'android' });
  const reverse = jest.mocked(Location.reverseGeocodeAsync);
  let finish!: () => void;
  reverse.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve([{ city: 'Durham', region: 'NC' } as Location.LocationGeocodedAddress]);
  })).mockResolvedValueOnce([{ city: 'Raleigh', region: 'NC' } as Location.LocationGeocodedAddress]);
  let tree!: renderer.ReactTestRenderer;
  try {
    await act(async () => { tree = renderer.create(<LocationSearchBox {...props} />); });
    expect(JSON.stringify(tree.toJSON())).toContain('35.999075, -78.910132');
    expect(tree.root.findAllByType(Text)[0].props.numberOfLines).toBeUndefined();
    await act(async () => { tree.update(<LocationSearchBox {...props} lat="35.779590" lon="-78.638179" />); });
    await act(async () => { finish(); });
    expect(JSON.stringify(tree.toJSON())).toContain('Raleigh, NC');
    expect(JSON.stringify(tree.toJSON())).not.toContain('Durham');
    await act(async () => { tree.update(<LocationSearchBox {...props} locationLabel="Manual" />); });
    expect(JSON.stringify(tree.toJSON())).toContain('Manual');
    expect(reverse).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => { tree?.unmount(); });
    Object.assign(Platform, { OS: os });
  }
});
