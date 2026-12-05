package app.causette.demo;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Activité recréée par le système après l'arrêt du processus : l'intent d'origine (lien d'invitation,
        // retour de MAS) a déjà été traité, on ne le rejoue pas.
        if (savedInstanceState != null) {
            setIntent(new Intent(Intent.ACTION_MAIN));
        }
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
