# Configuration

By default the Participatory Planning app takes the configuration from [`settings.json`](./assets/js/settings.json). You can override that by providing your own setting file as a query parameter:

`https://esri.github.io/participatory-planning?settings=[url]`

The settings parameter is expected to be a URL pointing to JSON file with the following structure:

```json
{
  "planningArea": [
    [-10386342.06150109, 5615127.64322342],
    [-10386092.200132804, 5615127.64322342],
    [-10386092.200132804, 5615368.682944138],
    [-10386342.06150109, 5615368.682944138]
  ],
  "planningAreaName": "Lake of the Isles, Minneapolis, MN",
  "webSceneId": "a6ce9a79990e491c965028da5e58fb92",
  "buildingFootprintsItemId": "your-building-footprints-feature-service-item-id"
}
```

1. `planningArea` contains the Web Mercator coordinates of the planning area
2. `planningAreaName` is the name of the area shown in the welcome screen of the app
3. `webSceneId` must point to a [Webscene](https://doc.arcgis.com/en/arcgis-online/reference/what-is-web-scene.htm), you can follow these steps to create your own:
   1. Create a [Webscene in ArcGIS Online](https://doc.arcgis.com/en/arcgis-online/get-started/get-started-with-scenes.htm)
   2. Add a `MplsParcels` FeatureLayer with a `FullAddress` field and a building [SceneLayer](https://developers.arcgis.com/javascript/latest/api-reference/esri-layers-SceneLayer.html) with item ID `4e329f77e60341cd99a75f99515fd969`. On startup and when starting a new plan, the app frames the WebScene `Focus area` overhead, facing north; if the scene has no focus area with that title, it frames the configured planning area. In global SceneViews, zooming out is capped at an altitude that fits the configured `planningArea` and adjusts when the viewport changes. The citywide extent mask is disabled, but the WebScene focus-area dimming remains enabled. The parcel layer view displays parcels intersecting the focus-area geometry (or configured planning area when there is no focus area) without changing other scene layers. Parcel-level tree point filtering is currently disabled, so the tree point cloud remains as configured in the WebScene while address search continues to zoom to the selected parcel. To re-enable filtering, set `ENABLE_PARCEL_TREE_POINT_FILTERING` to `true` in `src/scene/scene.tsx`. When enabled, the app loads the tree point cloud directly from item ID `3a571492ae1f4cfe8d7499cebab6e296`, buffers the selected and touching parcels by 20 feet, then queries and displays currently loaded points in a separate graphics layer. That client-side query is limited to points loaded in the view and does not fetch every point in the service.
   3. Capture a few slides with different perspectives of the planning area, they will show up at the upper navigation menu in the app
4. `buildingFootprintsItemId` must point to a queryable polygon Feature Service containing all relevant building footprints. The app retrieves and caches the footprints in the browser, then rejects tree placements within 10 feet of any footprint. If the service cannot return its footprints, tree placement is blocked rather than accepted without a clearance check.

A simple way of providing your own settings file is using [GitHub Gist](https://gist.github.com/) and passing the Gist's URL (raw version) to the app. This is an example for a planning area in Zug, Switzerland:

[`https://esri.github.io/participatory-planning?settings=https://gist.githubusercontent.com/arnofiva/82f57a3cc2d99769f573898560f74e3f/raw/zug.pp.json`](https://esri.github.io/participatory-planning?settings=https://gist.githubusercontent.com/arnofiva/82f57a3cc2d99769f573898560f74e3f/raw/zug.pp.json)

## GitHub Deployment

The live version is deployed using [GitHub pages using Github Actions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site). Pushing changes to the main branch will automatically redeploy the site and make it available shortly after.
