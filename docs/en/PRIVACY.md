# Privacy Policy

Last updated December 30, 2026

This policy explains how Anitabi App and the project website handle information related to their use.

## 1. How we handle data

The app has no accounts or advertising and does not sell user information. Favorites, pilgrimage plans, settings, map caches, and captured or generated comparison images are stored on your device by default and are not uploaded to servers operated by this project.

When you choose to share or import a pilgrimage plan, the plan name and spot identifiers are written into a QR code, share link, or plan file. They are transmitted only through the system share destination you select. This project does not operate a relay server.

Uninstalling the app or clearing its data may delete this content. Your device's system backup may store a separate copy.

## 2. Permissions

The app requests permissions only when you use the corresponding feature:

- **Location** is used to show your position on the map, calculate straight-line distances on your device when sorting plan locations by distance, plan walking routes, and provide live walking directions.
- **Camera**: Captures pilgrimage comparison photos and scans pilgrimage-plan QR codes.
- **Photos and media library**: Selects reference images and saves generated images.

You can deny or revoke permissions in system settings, but the related features may become unavailable. This project does not actively upload your location or image content to its own servers.

Viewing plan locations by distance requests foreground location permission separately. Its location listener stops when you turn off distance viewing, leave the plan page, or move the app to the background. Your current location and calculated distances are not written to the plan, and movement history is not stored.

When you start navigation, the app uses foreground location updates to identify turns, deviations, and arrival on your device. Navigation pauses location updates in the background and resumes with a fresh position when you return. Updates for navigation stop when you end the trip, arrive, or leave the plan map. The app does not save your walking history.

## 3. Third-party services

The app connects to the following third-party services:

- **anitabi.cn**: Provides location, anime, and image data.
- **Mapbox** provides maps and walking directions. The app sends your current coordinates and the destination coordinates to Mapbox when you preview a route, when a sustained deviation triggers automatic rerouting, or when you manually retry routing. Walking along the route, viewing steps, and adjusting the map do not trigger new routing requests.
- **Sentry**: Receives technical diagnostics such as crashes, performance data, app version, and device type. Default transmission of personally identifiable information (PII) is disabled.

These services may process necessary network information such as IP addresses, request times, and device types according to their own privacy policies.

## 4. Website analytics

The project website uses Umami Cloud and GoatCounter for website analytics. Umami provides aggregate data to maintainers; GoatCounter provides the cumulative, last-30-days, and today's page view counts shown on the website. The website sends page paths, browser and device information, and other technical data to these services. Query parameters and page fragments are excluded from the tracked page path. We do not use this for advertising tracking.

GoatCounter's public counter can also expose aggregate counts for individual pages to anyone who knows their paths; individual visitor records are not public. These services may process IP addresses to handle requests. For details on how each service handles data, see the [Umami privacy policy](https://umami.is/privacy) and [GoatCounter privacy policy](https://www.goatcounter.com/help/privacy).

## 5. Policy changes and contact

We will update this file if the app's data handling changes. For privacy questions, contact the maintainers through an Issue in this repository.
