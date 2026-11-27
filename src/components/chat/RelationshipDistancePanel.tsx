import React from 'react';
import { User } from '../../types';
import { DistanceService } from '../../services/distanceService';

interface RelationshipDistancePanelProps {
  currentUser: User;
  partner: User;
  isCloudMode?: boolean;
  onOpenLocationSettings: () => void;
}

export const RelationshipDistancePanel: React.FC<RelationshipDistancePanelProps> = ({
  currentUser,
  partner,
  isCloudMode = false,
  onOpenLocationSettings,
}) => {
  const myLoc = currentUser.locationSettings;
  const partnerLoc = partner.locationSettings;

  const mySharing = myLoc?.enabled && myLoc.coordinates;
  const partnerSharing =
    partnerLoc?.enabled &&
    partnerLoc.audience !== 'off' &&
    partnerLoc.coordinates;

  if (!mySharing) {
    return (
      <div className="relationship-panel panel-unshared">
        <div className="panel-content">
          <span className="panel-icon">📍</span>
          <div className="panel-text">
            <span className="panel-title">Relationship Distance</span>
            <span className="panel-subtitle">
              Your location is off • Turn on location sharing to calculate distance with {partner.name}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={onOpenLocationSettings}
        >
          Share Location
        </button>
      </div>
    );
  }

  if (!partnerSharing) {
    return (
      <div className="relationship-panel panel-unshared">
        <div className="panel-content">
          <span className="panel-icon">📍</span>
          <div className="panel-text">
            <span className="panel-title">Relationship Distance</span>
            <span className="panel-subtitle">
              Location not shared by {partner.name}
            </span>
          </div>
        </div>
        <span className="panel-badge-demo">{isCloudMode ? 'Consent Protected' : 'Demo Data'}</span>
      </div>
    );
  }

  const distance = DistanceService.calculateDistance(
    myLoc.coordinates!,
    partnerLoc.coordinates!
  );

  return (
    <div className="relationship-panel panel-connected">
      <div className="panel-content">
        <span className="panel-heart-icon">💖</span>
        <div className="panel-text">
          <div className="distance-highlight">
            <strong>~{distance.formattedKm} km</strong>
            <span className="distance-miles">({distance.formattedMiles} miles) apart</span>
          </div>
          <span className="panel-cities">
            {myLoc.coordinates!.city.replace(' (Demo)', '')} ⇄ {partnerLoc.coordinates!.city.replace(' (Demo)', '')}
          </span>
        </div>
      </div>

      <div className="panel-right-meta">
        <span className="demo-data-tag">
          {isCloudMode ? 'Live GPS Calculation' : 'Demo GPS Calculation'}
        </span>
        <button
          type="button"
          className="btn-link btn-change-loc"
          onClick={onOpenLocationSettings}
        >
          Settings
        </button>
      </div>
    </div>
  );
};
