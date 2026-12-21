package com.quickidea.demo.repository;

import com.quickidea.demo.framework.QuickSpring.Repository;
import com.quickidea.demo.model.Product;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Thread-safe in-memory product repository pre-seeded with developer gear.
 */
@Repository
public class ProductRepository {
    private final Map<Long, Product> store = new ConcurrentHashMap<>();
    private final AtomicLong idSeq = new AtomicLong(100);

    public ProductRepository() {
        save(new Product(null, "QuickIDEA Pro Keyboard", "Hardware", 149.00, 35));
        save(new Product(null, "Rust Systems Handbook", "Books", 54.50, 120));
        save(new Product(null, "4K UltraSharp Dev Monitor", "Hardware", 599.99, 14));
        save(new Product(null, "JVM Performance Tuning Guide", "Books", 42.00, 68));
    }

    public List<Product> findAll() {
        return new ArrayList<>(store.values());
    }

    public Optional<Product> findById(Long id) {
        return Optional.ofNullable(store.get(id));
    }

    public Product save(Product product) {
        if (product.getId() == null) {
            product.setId(idSeq.incrementAndGet());
        }
        store.put(product.getId(), product);
        return product;
    }

    public boolean deleteById(Long id) {
        return store.remove(id) != null;
    }
}
