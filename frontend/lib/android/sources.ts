// Public, read-only directories. Never pass a driver location or account in the URL.
const directories = {
  weigh: [
    {label:'California · Caltrans facilities',url:'https://dot.ca.gov/programs/traffic-operations/cvef'},
    {label:'Oregon · ODOT weigh stations',url:'https://www.oregon.gov/odot/mct/pages/oregon-weigh-stations.aspx'},
  ],
  parking: [
    {label:'Pilot / Flying J · Prime Parking',url:'https://pilotcompany.com/park'},
    {label:'TA / Petro · location details',url:'https://www.ta-petro.com/location/'},
    {label:'Love’s · location details',url:'https://www.loves.com/locations'},
  ],
  service: [
    {label:'CAT Scale locator',url:'https://catscale.com/cat-scale-locator/'},
    {label:'Blue Beacon truck washes',url:'https://bluebeacon.com/locations/'},
    {label:'Love’s · truck care',url:'https://www.loves.com/locations'},
    {label:'TA / Petro · truck service',url:'https://www.ta-petro.com/location/'},
  ],
};
export type Directory = keyof typeof directories;
export const checksFor = (kind:Directory) => directories[kind];
