/* Copyright 2024 Esri
 *
 * Licensed under the Apache License Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { useSuspenseQuery } from "@tanstack/react-query";
import { useSettingsQueryOptions } from "./settings";
import { useWebScene, WebScene } from "../arcgis/components/web-scene";
import {
  PropsWithChildren,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { SceneView } from "../arcgis/components/scene-view";
import { useMatch } from "react-router-dom";
import { useAccessorValue } from "../arcgis/hooks/useAccessorValue";
import ArcgisSceneView from "@arcgis/core/views/SceneView";
import SceneLayerView from "@arcgis/core/views/layers/SceneLayerView";
import { VectorTileLayer } from "../arcgis/components/vector-tile-layer";
import Polygon from "@arcgis/core/geometry/Polygon";
import type Extent from "@arcgis/core/geometry/Extent.js";
import SpatialReference from "@arcgis/core/geometry/SpatialReference";
import { GraphicsLayer } from "../arcgis/components/graphics-layer";
import { PerimeterGraphic } from "./perimeter-graphic";
import { SurfaceGraphic } from "./surface-graphic";
import FeatureFilter from "@arcgis/core/layers/support/FeatureFilter.js";
import { useSceneSettings } from "./scene-store";
import { useLocationState } from "../utilities/hooks";
import FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import SceneLayer from "@arcgis/core/layers/SceneLayer.js";
import PointCloudLayer from "@arcgis/core/layers/PointCloudLayer.js";
import CoreGraphicsLayer from "@arcgis/core/layers/GraphicsLayer.js";
import type Graphic from "@arcgis/core/Graphic.js";
import Search from "@arcgis/core/widgets/Search.js";
import type { PointCloudLayerView } from "@arcgis/core/views/layers/PointCloudLayerView.js";
import * as reactiveUtils from "@arcgis/core/core/reactiveUtils";
import { unionExecuteMany } from "@arcgis/core/geometry/operators/unionOperator.js";
import {
  geodesicBufferExecute,
  geodesicBufferIsLoaded,
  geodesicBufferLoad,
} from "@arcgis/core/geometry/operators/geodesicBufferOperator.js";
import PointSymbol3D from "@arcgis/core/symbols/PointSymbol3D.js";
import IconSymbol3DLayer from "@arcgis/core/symbols/IconSymbol3DLayer.js";

const TREE_POINT_CLOUD_ITEM_ID = "3a571492ae1f4cfe8d7499cebab6e296";
const BUILDING_SCENE_LAYER_ITEM_ID = "4e329f77e60341cd99a75f99515fd969";
const ENABLE_PARCEL_TREE_POINT_FILTERING = false;
const TREE_POINT_BUFFER_FEET = 20;
const DETAILED_POINTS_PER_INCH = 30;

function getMaxCameraAltitude(
  extent: Extent | null | undefined,
  width: number,
  height: number,
  fieldOfView: number,
) {
  if (!extent || width <= 0 || height <= 0) return null;

  const aspectRatio = width / height;
  const tanHalfVerticalFov =
    Math.tan((fieldOfView * Math.PI) / 360) *
    (height / Math.hypot(width, height));
  const requiredHeight =
    Math.max(extent.height, extent.width / aspectRatio) * 1.05;

  return requiredHeight / (2 * tanHalfVerticalFov) + 500;
}

export function Scene({ children }: PropsWithChildren) {
  const { data: settings } = useSuspenseQuery(useSettingsQueryOptions());

  return <WebScene websceneId={settings.webSceneId}>{children}</WebScene>;
}

export function View({ children }: PropsWithChildren) {
  const sceneSettings = useSceneSettings();

  const showBasemap = useAccessorValue(() => sceneSettings.basemap);
  const showPerimeter = useAccessorValue(() => sceneSettings.perimeter);
  const showSurface = useAccessorValue(() => sceneSettings.surface);
  const showBuildings = useAccessorValue(() => sceneSettings.buildings);
  const vp = useAccessorValue(() => sceneSettings.viewpoint);

  const scene = useWebScene();
  const view = useRef<ArcgisSceneView>(null);
  const searchWidget = useRef<Search | null>(null);
  const { data: settings } = useSuspenseQuery(useSettingsQueryOptions());
  const polygon = useMemo(
    () =>
      new Polygon({
        rings: [settings.planningArea],
        spatialReference: SpatialReference.WebMercator,
      }),
    [settings.planningArea],
  );

  const drawViewpoint = useAccessorValue(
    () => scene.presentation.slides.getItemAt(0)?.viewpoint,
  );

  const getFocusAreaGeometry = useCallback(() => {
    const focusArea = scene.focusAreas.areas.find(
      (area) => area.title === "Focus area",
    );
    return focusArea?.geometries.getItemAt(0);
  }, [scene]);

  const goToFocusArea = useCallback(
    async (sceneView: ArcgisSceneView) => {
      await scene.load();
      await sceneView.when();
      const extent = getFocusAreaGeometry()?.extent ?? polygon.extent;
      if (!extent) {
        throw new Error("Could not determine the focus area extent.");
      }
      await sceneView.goTo(
        {
          target: extent.clone().expand(1.1),
          heading: 0,
          tilt: 0,
        },
        { duration: 1500 },
      );
    },
    [getFocusAreaGeometry, polygon, scene],
  );

  useEffect(() => {
    const sceneView = view.current;
    if (!sceneView) return;

    let disposed = false;
    let search: Search | undefined;
    let queryPointCloud: PointCloudLayer | undefined;
    let filteredTreePoints: CoreGraphicsLayer | undefined;
    let sceneTreePointCloud: PointCloudLayer | undefined;
    let originalTreePointCloudVisibility = false;
    let pointCloudRenderer: PointCloudLayer["renderer"];
    let previewPointsPerInch = 0;
    let detailedPointsPerInch = 0;
    let selectionRequest = 0;
    const searchHandles: { remove(): void }[] = [];

    const initializeSearch = async () => {
      await scene.load();
      if (disposed) return;
      await sceneView.when();
      if (disposed) return;
      scene.ground.navigationConstraint = { type: "stay-above" };
      if (sceneView.viewingMode === "global") {
        const updateAltitudeLimit = () => {
          const maxAltitude = getMaxCameraAltitude(
            polygon.extent,
            sceneView.width,
            sceneView.height,
            sceneView.camera.fov,
          );
          if (maxAltitude != null) {
            sceneView.constraints.altitude.max = maxAltitude;
          }
        };
        updateAltitudeLimit();
        searchHandles.push(
          reactiveUtils.watch(
            () => `${sceneView.width}:${sceneView.height}`,
            updateAltitudeLimit,
          ),
          reactiveUtils.watch(
            () => sceneView.camera.fov,
            updateAltitudeLimit,
          ),
        );
      } else {
        console.warn(
          "The Minneapolis zoom-out limit requires a global SceneView.",
        );
      }
      const focusAreaGeometry = getFocusAreaGeometry();
      if (!focusAreaGeometry) {
        console.warn(
          'The web scene has no "Focus area"; filtering parcels to the configured planning area.',
        );
      }
      const parcelFilterGeometry = focusAreaGeometry ?? polygon;

      if (ENABLE_PARCEL_TREE_POINT_FILTERING) {
        const sceneTreeLayer = scene.layers.find(
          (layer) =>
            layer instanceof PointCloudLayer &&
            layer.portalItem?.id === TREE_POINT_CLOUD_ITEM_ID,
        );
        if (sceneTreeLayer instanceof PointCloudLayer) {
          sceneTreePointCloud = sceneTreeLayer;
          originalTreePointCloudVisibility = sceneTreeLayer.visible;
          sceneTreeLayer.visible = false;
        }
      }

      const buildingLayer = scene.layers.find(
        (layer) =>
          layer instanceof SceneLayer &&
          layer.portalItem?.id === BUILDING_SCENE_LAYER_ITEM_ID,
      );
      if (!(buildingLayer instanceof SceneLayer)) {
        throw new Error(
          `The web scene does not contain building layer "${BUILDING_SCENE_LAYER_ITEM_ID}".`,
        );
      }

      async function getParcelNeighborhood(
        parcelLayer: FeatureLayer,
        parcel: Polygon,
      ) {
        const query = parcelLayer.createQuery();
        query.geometry = parcel;
        query.spatialRelationship = "intersects";
        query.outFields = [parcelLayer.objectIdField];
        query.outSpatialReference = parcel.spatialReference;
        query.returnGeometry = true;

        const result = await parcelLayer.queryFeatures(query);
        const parcelGeometries = result.features
          .map((feature) => feature.geometry)
          .filter((geometry): geometry is Polygon => geometry instanceof Polygon);
        const geometry = unionExecuteMany([parcel, ...parcelGeometries]);
        if (!(geometry instanceof Polygon)) {
          throw new Error("Could not combine the searched parcel and its neighbors.");
        }
        if (!geodesicBufferIsLoaded()) await geodesicBufferLoad();
        const bufferedGeometry = geodesicBufferExecute(
          geometry,
          TREE_POINT_BUFFER_FEET,
          { unit: "feet" },
        );
        if (!(bufferedGeometry instanceof Polygon)) {
          throw new Error("Could not buffer the searched parcel neighborhood.");
        }
        const extent = bufferedGeometry.extent;
        if (!extent) {
          throw new Error("The searched parcel neighborhood has no extent.");
        }

        return { geometry: bufferedGeometry, extent };
      }

      if (ENABLE_PARCEL_TREE_POINT_FILTERING) {
        queryPointCloud = new PointCloudLayer({
          portalItem: { id: TREE_POINT_CLOUD_ITEM_ID },
          title: "Tree point query source",
          listMode: "hide",
          visible: false,
        });
        filteredTreePoints = new CoreGraphicsLayer({
          title: "Filtered tree points",
          listMode: "hide",
          visible: false,
          elevationInfo: { mode: "absolute-height" },
        });
        scene.layers.add(queryPointCloud);
        scene.layers.add(filteredTreePoints);
        await queryPointCloud.load();
        if (disposed) return;
        pointCloudRenderer = queryPointCloud.renderer;
        if (!pointCloudRenderer) {
          throw new Error("The direct tree point-cloud layer has no renderer.");
        }
        previewPointsPerInch = pointCloudRenderer.pointsPerInch;
        detailedPointsPerInch = Math.max(
          previewPointsPerInch,
          DETAILED_POINTS_PER_INCH,
        );
      }

      const layer = scene.layers.find((item) => item.title === "MplsParcels");
      if (!(layer instanceof FeatureLayer)) {
        throw new Error('The web scene does not contain a "MplsParcels" feature layer.');
      }
      const parcelLayer = layer;

      await parcelLayer.load();
      if (disposed) return;
      const parcelLayerView = await sceneView.whenLayerView(parcelLayer);
      parcelLayerView.filter = new FeatureFilter({
        geometry: parcelFilterGeometry,
        spatialRelationship: "intersects",
      });
      if (!parcelLayer.fields.some((field) => field.name === "FullAddress")) {
        throw new Error('The "MplsParcels" layer does not contain a "FullAddress" field.');
      }

      search = new Search({
        view: sceneView,
        includeDefaultSources: false,
        searchAllEnabled: false,
        popupEnabled: false,
        sources: [
          {
            layer: parcelLayer,
            searchFields: ["FullAddress"],
            displayField: "FullAddress",
            name: "Parcels",
            placeholder: "Search property address",
            suggestionTemplate: "{FullAddress}",
            searchTemplate: "{FullAddress}",
            exactMatch: false,
            minSuggestCharacters: 3,
          },
        ],
      });
      searchWidget.current = search;
      searchHandles.push(
        search.on("select-result", ({ result }) => {
          const geometry = result.feature.geometry;
          if (!(geometry instanceof Polygon)) {
            console.error("Selected parcel search result has no polygon geometry.", result.feature);
            return;
          }
          sceneSettings.selectedParcel = geometry.clone();
          if (!ENABLE_PARCEL_TREE_POINT_FILTERING) return;

          const request = ++selectionRequest;
          if (queryPointCloud) queryPointCloud.visible = false;
          if (filteredTreePoints) {
            filteredTreePoints.removeAll();
            filteredTreePoints.visible = false;
          }

          void (async () => {
            try {
              if (!queryPointCloud || !filteredTreePoints || !pointCloudRenderer) {
                throw new Error("The direct tree point-cloud layer is not initialized.");
              }
              const treePointsLayer = filteredTreePoints;

              const neighborhood = await getParcelNeighborhood(
                parcelLayer,
                geometry,
              );
              if (disposed || request !== selectionRequest) return;

              await sceneView.goTo(neighborhood.extent.expand(1.15));
              if (disposed || request !== selectionRequest) return;

              queryPointCloud.visible = true;
              const layerView = await sceneView.whenLayerView(queryPointCloud);
              if (!("queryFeatures" in layerView) || !("createQuery" in layerView)) {
                throw new Error("The direct tree point-cloud layer has no point-cloud layer view.");
              }
              const pointCloudLayerView = layerView as PointCloudLayerView;
              await new Promise<void>((resolve) => setTimeout(resolve, 100));
              await reactiveUtils.whenOnce(() => !pointCloudLayerView.updating);
              if (disposed || request !== selectionRequest) return;

              const query = pointCloudLayerView.createQuery();
              query.geometry = neighborhood.geometry;
              query.spatialRelationship = "intersects";
              query.returnGeometry = true;
              const result = await pointCloudLayerView.queryFeatures(query);
              if (disposed || request !== selectionRequest) return;

              if (result.features.length === 0) {
                queryPointCloud.visible = false;
                console.warn(
                  "No tree points for the selected parcel neighborhood are loaded at the current level of detail.",
                );
                return;
              }

              const symbol = new PointSymbol3D({
                symbolLayers: [
                  new IconSymbol3DLayer({
                    resource: { primitive: "circle" },
                    material: { color: "#087a4b" },
                    size: 5,
                  }),
                ],
              });
              const displayTreePoints = (features: Graphic[]) => {
                treePointsLayer.removeAll();
                treePointsLayer.addMany(
                  features.map((feature) => {
                    const graphic = feature.clone();
                    graphic.symbol = symbol;
                    return graphic;
                  }),
                );
              };
              displayTreePoints(result.features);
              treePointsLayer.visible = true;

              if (detailedPointsPerInch > previewPointsPerInch) {
                pointCloudRenderer.pointsPerInch = detailedPointsPerInch;
                await new Promise<void>((resolve) => setTimeout(resolve, 100));
                await reactiveUtils.whenOnce(
                  () => !pointCloudLayerView.updating,
                );
                if (disposed || request !== selectionRequest) return;

                const detailedResult =
                  await pointCloudLayerView.queryFeatures(query);
                if (disposed || request !== selectionRequest) return;
                if (detailedResult.features.length > 0) {
                  displayTreePoints(detailedResult.features);
                }
              }
              queryPointCloud.visible = false;
            } catch (error: unknown) {
              if (queryPointCloud) queryPointCloud.visible = false;
              console.error("Could not query the tree points for this parcel.", error);
            }
          })();
        }),
        search.on("search-clear", () => {
          selectionRequest++;
          sceneSettings.selectedParcel = null;
          if (queryPointCloud) queryPointCloud.visible = false;
          if (filteredTreePoints) {
            filteredTreePoints.removeAll();
            filteredTreePoints.visible = false;
          }
        }),
      );
      sceneView.ui.add(search, "top-right");
    };

    void initializeSearch().catch((error: unknown) => {
      if (!disposed) console.error("Could not initialize parcel address search.", error);
    });

    return () => {
      disposed = true;
      selectionRequest++;
      if (queryPointCloud) scene.layers.remove(queryPointCloud);
      if (filteredTreePoints) scene.layers.remove(filteredTreePoints);
      if (sceneTreePointCloud) {
        sceneTreePointCloud.visible = originalTreePointCloudVisibility;
      }
      for (const handle of searchHandles) handle.remove();
      if (search) {
        sceneView.ui.remove(search);
        search.destroy();
        if (searchWidget.current === search) searchWidget.current = null;
      }
    };
  }, [getFocusAreaGeometry, polygon, scene, sceneSettings]);

  const isRootRoute = useMatch("/") != null;
  const state = useLocationState();

  useEffect(() => {
    if (!isRootRoute) return;
    searchWidget.current?.clear();
    sceneSettings.selectedParcel = null;
  }, [isRootRoute, sceneSettings]);

  const cameFromDeepLink =
    !isRootRoute && state?.previousLocationPathname == null;
  const openedFromWelcome =
    !isRootRoute && state?.previousLocationPathname === "/";
  const playIntro = state?.playIntro && !cameFromDeepLink;

  useLayoutEffect(() => {
    if (isRootRoute) sceneSettings.setConfig("new-plan");
    else if (!isRootRoute) {
      if (cameFromDeepLink && view.current && drawViewpoint) {
        view.current.viewpoint = drawViewpoint;
        sceneSettings.setConfig("drawing");
      } else if (!playIntro) sceneSettings.setConfig("drawing-overview");
      if (playIntro) sceneSettings.setConfig("perimeter-overview");
    }
  }, [cameFromDeepLink, drawViewpoint, isRootRoute, playIntro, sceneSettings]);

  useEffect(() => {
    switch (vp) {
      case "initial":
        if (view.current) {
          void goToFocusArea(view.current).catch((error: unknown) => {
            console.error("Could not display the focus area viewpoint.", error);
          });
        }
        break;
      case "perimeter":
        view.current
          ?.goTo(polygon, { duration: 1500 })
          .finally(() => sceneSettings.setConfig("perimeter-intro"));
        break;
      case "drawing":
        if (openedFromWelcome) {
          sceneSettings.setConfig("drawing");
        } else if (view.current) {
          void goToFocusArea(view.current)
            .then(() => sceneSettings.setConfig("drawing"))
            .catch((error: unknown) => {
              console.error("Could not display the focus area viewpoint.", error);
            });
        }
    }
  }, [
    goToFocusArea,
    polygon,
    sceneSettings,
    openedFromWelcome,
    vp,
  ]);

  const buildingLayerView = useAccessorValue(
    () => {
      const layerView = view.current?.allLayerViews.find(
        (lv) =>
          lv.layer instanceof SceneLayer &&
          lv.layer.portalItem?.id === BUILDING_SCENE_LAYER_ITEM_ID,
      );
      return layerView instanceof SceneLayerView ? layerView : undefined;
    },
  );

  useLayoutEffect(() => {
    if (buildingLayerView == null) return;

    if (!showBuildings) {
      const filter = new FeatureFilter({
        geometry: polygon,
        spatialRelationship: "disjoint",
      });
      buildingLayerView.filter = filter;
    } else {
      buildingLayerView.filter = null!;
    }
  }, [buildingLayerView, polygon, showBuildings]);

  return (
    <SceneView ref={view}>
      <VectorTileLayer
        itemId="5cf1abb43c25482e8a9e373953498999"
        hidden={showBasemap}
      />
      <GraphicsLayer elevationMode="on-the-ground">
        {showPerimeter ? (
          <PerimeterGraphic
            perimeter={settings.planningArea}
            onComplete={() => sceneSettings.setConfig("surface-intro")}
            isActive={showPerimeter}
          />
        ) : null}
        {showSurface ? (
          <SurfaceGraphic
            surface={settings.planningArea}
            isActive={showSurface}
            onComplete={() => sceneSettings.setConfig("drawing-overview")}
          />
        ) : null}
      </GraphicsLayer>
      {children}
      {/*
        The citywide extent mask is intentionally disabled; parcels are filtered
        directly to the WebScene focus area instead.
        <GraphicsLayer elevationMode="on-the-ground">
          {showFocusArea ? (
            <FocusAreaGraphic
              surface={settings.planningArea}
              isActive={showFocusArea}
            />
          ) : null}
        </GraphicsLayer>
      */}
    </SceneView>
  );
}
