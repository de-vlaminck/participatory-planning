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

import { HUDSubBar } from "../hud-sub-bar";
import { NewPlanModal } from "../dialogs/new-plan";
import { ToolbarButton, GridButton, ToolkitButton } from "../hud-button";
import { useAccessorValue } from "../../arcgis/hooks/useAccessorValue";
import { ComponentProps, PropsWithChildren, Suspense, useEffect, useMemo, useRef } from "react";

import { Dialog, DialogTrigger, Popover } from "react-aria-components";
import { EditorToolConfig } from "../../editor/tool-config";
import { Toolkits, ToolkitConfig } from "../tool-config";
import { useMatch } from "react-router-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { HUDSubGrid } from "../hud-sub-grid";
import { useSceneSettings } from "../../scene/scene-store";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { getStyleName, styleNameMatchesGroup, webStyleGroupItemsQueryOptions, webStyleGroupListQueryOptions } from "../../scene/web-styles";
import PortalItem from "@arcgis/core/portal/PortalItem";
import { createGeometry, useEditor } from "../../editor/editor";
import { useSceneView } from "../../arcgis/components/scene-view";
import { GraphicsLayer, useGraphicsContext } from "../../arcgis/components/graphics-layer";
import { useSettingsQueryOptions } from "../../scene/settings";
import Polygon from "@arcgis/core/geometry/Polygon";
import SpatialReference from "@arcgis/core/geometry/SpatialReference";
import Point from "@arcgis/core/geometry/Point";
import FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import * as geodesicBufferOperator from "@arcgis/core/geometry/operators/geodesicBufferOperator";
import * as intersectsOperator from "@arcgis/core/geometry/operators/intersectsOperator";

const buildingFootprintsCache = new WeakMap<
  FeatureLayer,
  Map<string, Promise<Polygon[]>>
>();
const visibleTreeSpecies = new Set([
  "ulmus",
  "abies",
  "tilia",
  "juglans",
  "crataegus",
  "aesculus",
  "larix",
  "pinus",
  "acer",
  "picea",
  "betula",
  "juniperus",
  "amelanchier",
  "quercus",
]);

export function Toolbar(props: { identityDialog: boolean, selectedToolkit: string | null, toggleToolkit: (toolkit: string) => void; }) {
  const ref = useRef<HTMLDivElement>(null);
  const editor = useEditor();

  const staticToolkits = Toolkits
    .filter(toolkit => toolkit.tools != null);

  const isRootRoute = useMatch("/") != null;

  const sceneSettings = useSceneSettings();
  const showGraphics = useAccessorValue(() => sceneSettings.graphics);

  const { data } = useSuspenseQuery(webStyleGroupListQueryOptions());
  const { data: settings } = useSuspenseQuery(useSettingsQueryOptions());
  const buildingFootprintLayer = useMemo(
    () =>
      new FeatureLayer({
        portalItem: { id: settings.buildingFootprintsItemId },
      }),
    [settings.buildingFootprintsItemId],
  );

  const dynamicToolkits = Toolkits
    .filter(toolkit => toolkit.tools == null && toolkit.id !== 'gltf');
  const dynamicElevationMode =
    dynamicToolkits[0]?.elevationMode ?? "relative-to-scene";

  const dynamicToolkitPortalItems = dynamicToolkits.map(toolkit => [
    toolkit,
    data?.filter(item => styleNameMatchesGroup(toolkit.id, getStyleName(item)))
  ] as const);

  useEffect(() => {
    editor.activeOperation?.cancel()
  }, [editor, props.selectedToolkit])

  const queryClient = useQueryClient();
  useEffect(() => {
    data.map(item => queryClient.prefetchQuery(webStyleGroupItemsQueryOptions(item)))
  }, [data, queryClient])

  return (
    <div
      ref={ref}
      className="bg-white/80 w-fit flex rounded-lg justify-between gap-8 p-4 px-12 pointer-events-auto"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          editor.activeOperation?.cancel();
        }
      }}
    >
      {!props.identityDialog ? <NewPlanModal /> : null}
      <GraphicsLayer key={isRootRoute ? 'reset-on-the-ground' : 'draw-on-the-ground'} hidden={!showGraphics} elevationMode="on-the-ground">
        {
          staticToolkits.map(toolkit => (
            <Toolkit
              key={toolkit.id}
              selected={props.selectedToolkit === toolkit.id}
              toggle={() => props.toggleToolkit(toolkit.id)}
              triggerRef={ref}
              tool={toolkit}
              closeWhenActive={toolkit.closeWhenActive}
            >
              <HUDSubBar>
                {toolkit.tools!.map(tool => (
                  <BarButtonToolTrigger
                    key={tool.id}
                    toolkit={toolkit.id}
                    id={tool.id}
                    label={tool.label}
                    drawingMode={toolkit.drawingMode}
                    symbol={tool.symbol}
                  />
                ))}
              </HUDSubBar>
            </Toolkit>
          ))
        }
      </GraphicsLayer>
      <GraphicsLayer key={isRootRoute ? 'reset-relative-to-scene' : 'draw-relative-to-scene'} hidden={!showGraphics} elevationMode={dynamicElevationMode} title="points">
        {
          dynamicToolkitPortalItems.map(([toolkit, styleGroup]) => (
            <Toolkit
              key={toolkit.id}
              selected={props.selectedToolkit === toolkit.id}
              toggle={() => props.toggleToolkit(toolkit.id)}
              triggerRef={ref}
              tool={toolkit}
              closeWhenActive={toolkit.closeWhenActive}
            >
              <HUDSubGrid>
                <Suspense>
                  {
                    styleGroup.map(style => (
                      <DynamicTools
                        key={style.id}
                        item={style}
                        toolkit={toolkit}
                        buildingFootprintLayer={buildingFootprintLayer}
                      />
                    ))
                  }
                </Suspense>
              </HUDSubGrid>
            </Toolkit>
          ))
        }
      </GraphicsLayer>

      {/* <Submission
        onOpen={() => {
          if (props.selectedToolkit) props.toggleToolkit(props.selectedToolkit);
        }}
      /> */}
    </div>
  )
}

function useTool(
  props: EditorToolConfig & { buildingFootprintLayer?: FeatureLayer },
) {
  const view = useSceneView();
  const layer = useGraphicsContext();
  const editor = useEditor();
  const sceneSettings = useSceneSettings();
  const { data: settings } = useSuspenseQuery(useSettingsQueryOptions());
  const selectedParcel = useAccessorValue(() => sceneSettings.selectedParcel);
  const polygon = useMemo(() => new Polygon({
    rings: [settings.planningArea],
    spatialReference: SpatialReference.WebMercator
  }), [settings.planningArea])
  const boundary = selectedParcel ?? polygon;

  const mutation = useMutation({
    mutationFn: () => {
      sceneSettings.graphics = true;
      const operation = createGeometry({
        view,
        layer,
        symbol: props.symbol,
        boundary,
        validatePoint:
          props.toolkit === "trees"
            ? (point) => {
                if (!props.buildingFootprintLayer) {
                  throw new Error("The building footprint layer is not configured.");
                }
                return isValidTreePlacement(point, props.buildingFootprintLayer);
              }
            : undefined,
      })

      editor.applyOperation(operation);
      return operation.promise;
    },
    onSuccess: () => {
      if (props.drawingMode === 'continuous') mutation.mutate();
    }
  })

  return { start: mutation.mutate, isActive: mutation.isPending }
}

function Toolkit(props: PropsWithChildren<{
  triggerRef: ComponentProps<typeof Popover>['triggerRef'],
  tool: ToolkitConfig,
  closeWhenActive?: boolean,
  selected: boolean,
  toggle: () => void;
}>) {
  const editor = useEditor();

  const isActive = useAccessorValue(() => editor.isActive);

  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const isOpen =
    props.closeWhenActive ? props.selected && !isActive : props.selected

  useEffect(() => {
    const controller = new AbortController();
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (editor.activeOperation) {
          editor.activeOperation?.cancel();
        } else if (props.selected) {
          props.toggle();
        }
      }
      if (event.key === 'c') {
        editor.activeOperation?.complete();
      }
    }, { signal: controller.signal, capture: true })

    return () => { controller.abort() }
  })

  return (
    <DialogTrigger>
      <ToolkitButton ref={buttonRef} onPress={() => props.toggle()} isActive={props.selected}>
        <span >{<Icon icon={props.tool.icon} />}</span>
        <span className="text-xs">{props.tool.name}</span>
      </ToolkitButton>
      <Popover
        isNonModal
        offset={16}
        shouldCloseOnInteractOutside={(element) => {
          return element instanceof HTMLButtonElement && element !== buttonRef.current
        }}
        triggerRef={props.triggerRef}
        isOpen={isOpen}
        ref={popoverRef}
      >
        <Dialog>
          {props.children}
        </Dialog>
      </Popover>
    </DialogTrigger >
  )
}

function GridButtonToolTrigger(
  props: PropsWithChildren<
    EditorToolConfig & { buildingFootprintLayer?: FeatureLayer }
  >,
) {
  const { start, isActive } = useTool(props);

  return (
    <GridButton onPress={start} isActive={isActive}>
      {props.children}
    </GridButton>
  )
}

function BarButtonToolTrigger(props: EditorToolConfig) {
  const { start, isActive } = useTool({ ...props });

  return (
    <ToolbarButton onPress={start} isActive={isActive}>
      {props.label}
    </ToolbarButton>
  )
}

function DynamicTools(props: {
  toolkit: ToolkitConfig;
  item: PortalItem;
  buildingFootprintLayer: FeatureLayer;
}) {
  const { data } = useSuspenseQuery(webStyleGroupItemsQueryOptions(props.item))
  const styles =
    props.toolkit.id === "trees"
      ? data.filter((style) =>
          visibleTreeSpecies.has(style.name.trim().toLowerCase()),
        )
      : data;

  return (
    styles.map(style => (
      <GridButtonToolTrigger
        key={style.name}
        id={style.name}
        label={style.name}
        symbol={style.symbol}
        toolkit={props.toolkit.id}
        drawingMode={props.toolkit.drawingMode}
        buildingFootprintLayer={props.buildingFootprintLayer}
      >
        <img
          src={style.thumbnail}
          alt=""
          className="h-[50px] w-[50px] object-contain opacity-100 drop-shadow-sm"
        />
        <span className="w-full truncate text-center text-[10px] leading-3">
          {style.name}
        </span>
      </GridButtonToolTrigger>
    ))
  )
}

async function isValidTreePlacement(
  point: Point,
  footprintLayer: FeatureLayer,
) {
  const spatialReference = point.spatialReference;
  if (spatialReference == null) {
    throw new Error("The tree placement has no spatial reference.");
  }

  const footprints = await getBuildingFootprints(
    footprintLayer,
    spatialReference,
  );
  if (!geodesicBufferOperator.geodesicBufferIsLoaded()) {
    await geodesicBufferOperator.geodesicBufferLoad();
  }

  const clearanceArea = geodesicBufferOperator.geodesicBufferExecute(
    point,
    10,
    { unit: "feet" },
  );
  if (!clearanceArea) {
    throw new Error("Could not create the 10-foot building clearance area.");
  }

  return !footprints.some((footprint) =>
    intersectsOperator.intersectsExecute(clearanceArea, footprint),
  );
}

async function getBuildingFootprints(
  layer: FeatureLayer,
  spatialReference: SpatialReference,
) {
  let cacheBySpatialReference = buildingFootprintsCache.get(layer);
  if (cacheBySpatialReference == null) {
    cacheBySpatialReference = new Map();
    buildingFootprintsCache.set(layer, cacheBySpatialReference);
  }

  const cacheKey = JSON.stringify(spatialReference.toJSON());
  const cachedFootprints = cacheBySpatialReference.get(cacheKey);
  if (cachedFootprints != null) return cachedFootprints;

  const request = queryBuildingFootprints(layer, spatialReference);
  const cachedRequest = request.catch((error: unknown) => {
    cacheBySpatialReference.delete(cacheKey);
    throw error;
  });
  cacheBySpatialReference.set(cacheKey, cachedRequest);
  return cachedRequest;
}

async function queryBuildingFootprints(
  layer: FeatureLayer,
  spatialReference: SpatialReference,
) {
  await layer.load();
  if (layer.geometryType !== "polygon") {
    throw new Error(
      "The configured building footprint layer must contain polygons.",
    );
  }

  const pageSize = 1000;
  const query = layer.createQuery();
  query.returnGeometry = true;
  query.outFields = [layer.objectIdField];
  query.outSpatialReference = spatialReference;
  query.num = pageSize;
  query.orderByFields = [layer.objectIdField];

  const footprints: Polygon[] = [];
  while (true) {
    query.start = footprints.length;
    const result = await layer.queryFeatures(query);
    for (const feature of result.features) {
      if (!(feature.geometry instanceof Polygon)) {
        throw new Error(
          "The configured building footprint layer returned a non-polygon feature.",
        );
      }
      footprints.push(feature.geometry);
    }

    if (result.features.length < pageSize) break;
  }

  if (footprints.length === 0) {
    throw new Error("The building footprint layer returned no polygons.");
  }

  return footprints;
}

function Icon(props: ComponentProps<typeof FontAwesomeIcon>) {
  return <FontAwesomeIcon {...props} className='h-[25px] aspect-square' />
}
